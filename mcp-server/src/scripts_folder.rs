//! The one folder on this computer that a session may read from.

use std::path::{Component, Path};
use std::time::SystemTime;

use anyhow::{Context, Result, bail, ensure};
use tokio::fs;
use tokio::task::spawn_blocking;

/// What the game takes. Nothing else in the folder is any of our business.
const EXTENSIONS: [&str; 7] = ["js", "jsx", "ts", "tsx", "txt", "json", "css"];

/// Far more than a script, and far less than what would trouble the game.
const MAX_BYTES: u64 = 1_000_000;

/// Read a file by its path inside the folder. The errors are for a model.
pub(crate) async fn read(folder: &Path, path: &str) -> Result<String> {
    let asked = Path::new(path);
    let plain = asked
        .components()
        .all(|part| matches!(part, Component::Normal(_)));
    ensure!(
        plain && !path.is_empty() && !path.contains('\\'),
        "{path} isn't a path inside the scripts folder. Give one like `hack.js` or \
         `lib/network.js`."
    );
    ensure!(
        taken(asked),
        "The game doesn't take files like {path}, only these: {}.",
        EXTENSIONS.join(", ")
    );

    // Follow links before looking at where it really is.
    let folder = fs::canonicalize(folder)
        .await
        .context("The scripts folder is gone.")?;
    let Ok(file) = fs::canonicalize(folder.join(asked)).await else {
        bail!("There is no {path} in the scripts folder.");
    };
    ensure!(
        file.starts_with(&folder),
        "{path} is a link to somewhere outside the scripts folder."
    );
    let size = fs::metadata(&file).await?.len();
    ensure!(size <= MAX_BYTES, "{path} is too big: {size} bytes.");
    fs::read_to_string(&file)
        .await
        .with_context(|| format!("{path} couldn't be read as text."))
}

/// More than anyone's scripts, and a sign that it's the wrong folder.
const MAX_FILES: usize = 1_000;

/// Changes when a file does.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Stamp {
    modified: SystemTime,
    size: u64,
}

/// Every file in the folder that the game takes, by its path inside it. Leaves
/// out hidden files and folders, and doesn't follow links.
pub(crate) async fn list(folder: &Path) -> Result<Vec<(String, Stamp)>> {
    let folder = folder.to_owned();
    spawn_blocking(move || {
        let mut files = Vec::new();
        find(&folder, "", &mut files).context("The scripts folder couldn't be read.")?;
        ensure!(
            files.len() <= MAX_FILES,
            "The scripts folder has more than {MAX_FILES} files in it."
        );
        files.sort_by(|(a, _), (b, _)| a.cmp(b));
        Ok(files)
    })
    .await?
}

fn find(folder: &Path, inside: &str, files: &mut Vec<(String, Stamp)>) -> std::io::Result<()> {
    for entry in std::fs::read_dir(folder)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|name| !name.starts_with('.')) else {
            continue;
        };
        let path = format!("{inside}{name}");
        // For a link, this is about the link itself.
        let kind = entry.file_type()?;
        if kind.is_dir() {
            find(&entry.path(), &format!("{path}/"), files)?;
        } else if kind.is_file() && taken(Path::new(name)) {
            let metadata = entry.metadata()?;
            let stamp = Stamp {
                modified: metadata.modified()?,
                size: metadata.len(),
            };
            files.push((path, stamp));
        }
        if files.len() > MAX_FILES {
            break;
        }
    }
    Ok(())
}

/// Whether the game takes files like this.
fn taken(path: &Path) -> bool {
    let extension = path.extension().and_then(|extension| extension.to_str());
    extension.is_some_and(|extension| EXTENSIONS.contains(&extension))
}
