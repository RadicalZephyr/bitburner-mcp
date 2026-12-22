//! The one folder on this computer that a session may read from.

use std::path::{Component, Path};

use anyhow::{Context, Result, bail, ensure};
use tokio::fs;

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
    let extension = asked.extension().and_then(|extension| extension.to_str());
    ensure!(
        extension.is_some_and(|extension| EXTENSIONS.contains(&extension)),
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
