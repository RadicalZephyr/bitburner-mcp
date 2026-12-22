//! The guide, and the promise that comes with it: a new player's session never
//! learns from us what comes later in the game.

mod common;

use bitburner_mcp::{Session, Tier};
use serde_json::{Value, json};

use common::{Client, Daemon, error_text, meta, options, result_text};

const TIERS: [Tier; 3] = [Tier::Analyst, Tier::Writer, Tier::Player];

/// Names and phrases from later in the game, in lower case. Players find out
/// what these are by playing, and that includes that they exist.
const LATE: [&str; 27] = [
    "bitnode",
    "bit node",
    "bitverse",
    "source-file",
    "source file",
    "sourcefile",
    "red pill",
    "daedalus",
    "illuminati",
    "covenant",
    "w0r1d",
    "d43m0n",
    "fl1ght",
    "the-cave",
    "singularity",
    "bladeburner",
    "sleeve",
    "stanek",
    "grafting",
    "intelligence",
    "hacknet server",
    "endgame",
    "end game",
    "late game",
    "late-game",
    "spoil",
    "advanced/",
];

async fn start(tier: Tier, late_game: bool) -> (Daemon, Client) {
    let daemon = Daemon::start(options()).await;
    // With everything on, so that every tool there is gets checked.
    let session = Session {
        tier,
        late_game,
        scripts: Some(".".into()),
        ..Session::default()
    };
    let client = Client::spawn_with(daemon.addr, session, || Ok(()));
    (daemon, client)
}

/// The names in the list of pages.
async fn pages(client: &mut Client) -> Vec<String> {
    let list = client.call("read_guide", json!({})).await;
    result_text(&list)
        .lines()
        .map(|line| line.split_once(": ").expect("a title").0.to_owned())
        .collect()
}

async fn read(client: &mut Client, page: &str) -> String {
    let response = client.call("read_guide", json!({"page": page})).await;
    assert_ne!(response["result"]["isError"], true, "{response}");
    result_text(&response).to_owned()
}

async fn discover(client: &mut Client) -> Value {
    client
        .request("server/discover", json!({"_meta": meta()}))
        .await
}

#[tokio::test]
async fn the_guide_works_without_a_game() {
    let (_daemon, mut client) = start(Tier::Analyst, false).await;

    assert!(pages(&mut client).await.contains(&"basic/ram".to_owned()));
    let page = read(&mut client, "basic/ram").await;

    assert!(page.starts_with("# RAM"), "{page}");
    assert_eq!(read(&mut client, "/basic/ram.md").await, page);
}

#[tokio::test]
async fn a_late_page_looks_like_a_typo() {
    for tier in TIERS {
        let (_daemon, mut client) = start(tier, false).await;
        let mut answers = Vec::new();
        for page in ["advanced/bitnodes", "advanced/nonsense"] {
            let response = client.call("read_guide", json!({"page": page})).await;
            answers.push(error_text(&response).replace(page, "PAGE"));
        }
        assert_eq!(answers[0], answers[1]);
    }
}

#[tokio::test]
async fn the_late_game_has_every_page_and_no_instructions() {
    for tier in TIERS {
        let (_daemon, mut client) = start(tier, true).await;

        let pages = pages(&mut client).await;

        assert!(pages.contains(&"basic/ram".to_owned()));
        assert!(pages.contains(&"advanced/bitnodes".to_owned()));
        read(&mut client, "advanced/bitnodes").await;
        let discovered = discover(&mut client).await;
        assert_eq!(discovered["result"]["instructions"], Value::Null);
    }
}

#[tokio::test]
async fn new_players_get_instructions_either_way() {
    let (daemon, mut client) = start(Tier::Analyst, false).await;
    let discovered = discover(&mut client).await;
    let mut old = Client::spawn(daemon.addr);
    let initialized = old.initialize("2025-11-25").await;

    let instructions = &discovered["result"]["instructions"];
    assert!(
        instructions
            .as_str()
            .is_some_and(|text| text.contains("read_guide")),
        "{discovered}"
    );
    assert_eq!(&initialized["result"]["instructions"], instructions);
}

#[tokio::test]
async fn nothing_a_new_player_gets_looks_ahead() {
    for tier in TIERS {
        let (_daemon, mut client) = start(tier, false).await;
        let list = json!({"_meta": meta()});
        let mut received = vec![
            (
                "discover".to_owned(),
                discover(&mut client).await.to_string(),
            ),
            (
                "tools".to_owned(),
                client.request("tools/list", list).await.to_string(),
            ),
            (
                "pages".to_owned(),
                client.call("read_guide", json!({})).await.to_string(),
            ),
            (
                "typo".to_owned(),
                client
                    .call("read_guide", json!({"page": "x"}))
                    .await
                    .to_string(),
            ),
            ("no game".to_owned(), client.call_error().await),
        ];
        for page in pages(&mut client).await {
            let text = read(&mut client, &page).await;
            received.push((page, text));
        }

        for (what, text) in received {
            let text = text.to_lowercase();
            for term in LATE {
                assert!(!text.contains(term), "{what} says {term:?}");
            }
        }
    }
}

#[tokio::test]
async fn links_lead_to_pages_you_can_open() {
    for late_game in [false, true] {
        let (_daemon, mut client) = start(Tier::Analyst, late_game).await;
        let pages = pages(&mut client).await;
        for page in &pages {
            let text = read(&mut client, page).await;
            for link in text.split("](").skip(1) {
                let target = link.split(')').next().expect("a target");
                let known = target.contains("://") || pages.iter().any(|page| page == target);
                assert!(known, "{page} links to {target}");
            }
        }
    }
}
