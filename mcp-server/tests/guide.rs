//! The guide and the API reference, and the promise that comes with it: a new player's session never
//! learns from us what comes later in the game.

mod common;

use bitburner_mcp::{Session, Tier};
use serde_json::{Value, json};

use common::{Client, Daemon, FakeGame, error_text, meta, options, result_text};

const TIERS: [Tier; 3] = [Tier::Analyst, Tier::Writer, Tier::Player];

/// Names and phrases from later in the game, in lower case. Players find out
/// what these are by playing, and that includes that they exist.
const LATE: [&str; 32] = [
    "obtain this upgrade",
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
    "fragment",
    "flum3",
    "hashes",
    "sf-",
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

/// Tell the daemon that this game's player has finished a BitNode, and wait
/// until it has read that.
async fn reach_late_game(game: &mut FakeGame, client: &mut Client) {
    game.send(json!({"type": "late_game"})).await;
    for _ in 0..100 {
        if pages(client)
            .await
            .contains(&"advanced/bitnodes".to_owned())
        {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("the late pages never came");
}

async fn has_factions(client: &mut Client) -> bool {
    let list = client.request("tools/list", json!({"_meta": meta()})).await;
    let tools = list["result"]["tools"].as_array().expect("tools");
    tools.iter().any(|tool| tool["name"] == "factions")
}

#[tokio::test]
async fn finishing_a_bitnode_opens_everything_in_the_same_session() {
    let (daemon, mut client) = start(Tier::Analyst, false).await;
    let mut game = FakeGame::connected(daemon.addr).await;
    assert!(!has_factions(&mut client).await);

    reach_late_game(&mut game, &mut client).await;

    assert!(has_factions(&mut client).await);
    let api = client
        .call("read_api", json!({"name": "ns.singularity"}))
        .await;
    assert_ne!(api["result"]["isError"], true, "{api}");
    // The way of helping stays, and the part about finding out goes.
    let discovered = discover(&mut client).await;
    let instructions = discovered["result"]["instructions"].as_str().expect("some");
    assert!(instructions.contains("Give one step at a time"));
    assert!(instructions.contains("finished a BitNode"));
    assert!(!instructions.contains("find out by playing"));
}

#[tokio::test]
async fn the_model_hears_once_that_everything_is_open() {
    let (daemon, mut client) = start(Tier::Analyst, false).await;
    let mut game = FakeGame::connected(daemon.addr).await;
    let mut notes = 0;
    game.send(json!({"type": "late_game"})).await;
    for _ in 0..20 {
        let answer = client
            .call("read_guide", json!({"page": "basic/ram"}))
            .await;
        notes += answer.to_string().matches("has finished a BitNode").count();
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(notes, 1);

    // Someone who said so from the start has nothing to hear.
    let session = Session {
        late_game: true,
        ..Session::default()
    };
    let mut client = Client::spawn_with(daemon.addr, session, || Ok(()));
    let answer = client
        .call("read_guide", json!({"page": "basic/ram"}))
        .await;
    assert!(!answer.to_string().contains("has finished a BitNode"));
}

#[tokio::test]
async fn another_save_starts_without_the_late_game() {
    let (daemon, mut client) = start(Tier::Analyst, false).await;
    let mut game = FakeGame::connected(daemon.addr).await;
    reach_late_game(&mut game, &mut client).await;

    let _other = FakeGame::connected(daemon.addr).await;

    assert!(!has_factions(&mut client).await);
    assert!(
        !pages(&mut client)
            .await
            .contains(&"advanced/bitnodes".to_owned())
    );
}

/// Both kinds of client: one that asks to hear of changes, and one that did the
/// `initialize` handshake.
#[tokio::test]
async fn clients_hear_that_the_tools_changed() {
    let (daemon, mut listening) = start(Tier::Analyst, false).await;
    let mut old = Client::spawn(daemon.addr);
    old.initialize("2025-11-25").await;
    old.send(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
        .await;
    old.request("tools/list", json!({})).await;
    let mut game = FakeGame::connected(daemon.addr).await;
    let params = json!({"notifications": {"toolsListChanged": true}, "_meta": meta()});
    let listen = json!({
        "jsonrpc": "2.0", "id": "l", "method": "subscriptions/listen", "params": params,
    });
    listening.send(listen).await;
    for _ in 0..2 {
        listening.receive().await;
    }

    game.send(json!({"type": "late_game"})).await;

    for client in [&mut listening, &mut old] {
        let heard = client.receive().await;
        assert_eq!(heard["method"], "notifications/tools/list_changed");
    }
}

/// The tool `factions`, and the arguments of `wait_until` that go with it.
#[tokio::test]
async fn only_the_late_game_can_ask_about_factions() {
    for late_game in [false, true] {
        let (_daemon, mut client) = start(Tier::Analyst, late_game).await;

        let list = client.request("tools/list", json!({"_meta": meta()})).await;
        let tools = list["result"]["tools"].as_array().expect("tools").clone();
        let find = |name: &str| tools.iter().find(|tool| tool["name"] == name);
        let wait_until = find("wait_until").expect("wait_until");
        let arguments = wait_until["inputSchema"]["properties"]
            .as_object()
            .expect("properties");

        assert_eq!(find("factions").is_some(), late_game);
        for name in ["faction", "company", "reputation_above"] {
            assert_eq!(arguments.contains_key(name), late_game, "{name}");
        }
        // That's for us, and not part of JSON Schema.
        assert!(!list.to_string().contains("\"needs\""));

        // Refused like any argument that doesn't exist, without asking the game.
        if !late_game {
            let args = json!({"faction": "CyberSec", "reputation_above": 1});
            let refused = client.call("wait_until", args).await;
            let refused = error_text(&refused);
            assert!(refused.contains("There is no argument"), "{refused}");
        }
    }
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
        let (daemon, mut client) = start(tier, false).await;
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

        for version in API_VERSIONS {
            let _game = play_version(&daemon, &mut client, version).await;
            for name in api_names() {
                let response = client.call("read_api", json!({"name": name})).await;
                // Whoever asks for a late one has said its name already.
                let text = response.to_string().replace(&name, "");
                if response["result"]["isError"] == true {
                    received.push((format!("{version} without {name}"), text));
                } else {
                    let page = result_text(&response).to_owned();
                    received.push((format!("{version} {name}"), page));
                }
            }
            let index = client.call("read_api", json!({})).await;
            received.push((format!("{version} api"), index.to_string()));
        }

        // What to ask first, and then the advice for each pair of answers.
        let questions = client.call("play_style", json!({})).await;
        received.push(("questions".to_owned(), questions.to_string()));
        for programming in ["never", "a little", "comfortable"] {
            for scripts in ["teach me", "write them with me", "write them for me"] {
                let answers = json!({"programming": programming, "scripts": scripts});
                let advice = client.call("play_style", answers.clone()).await;
                received.push((answers.to_string(), advice.to_string()));
                let later = client.call("play_style", json!({})).await;
                received.push((answers.to_string(), later.to_string()));
            }
        }

        for (what, text) in received {
            // The CIA is just a place to work.
            let text = text
                .to_lowercase()
                .replace("central intelligence agency", "");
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

const API_VERSIONS: [&str; 2] = ["3.0.1", "3.0.2"];

/// Connect a game of this version, and wait until the reference is for it.
async fn play_version(daemon: &Daemon, client: &mut Client, version: &str) -> FakeGame {
    let mut game = FakeGame::connected(daemon.addr).await;
    game.send(json!({"type": "game", "version": version})).await;
    for _ in 0..100 {
        let list = client.call("read_api", json!({})).await;
        if result_text(&list).starts_with(&format!("For Bitburner {version}, like this game.")) {
            return game;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("the reference never was for {version}");
}

/// Every name in the API, late ones and those of every version included.
fn api_names() -> Vec<String> {
    let api: Value =
        serde_json::from_str(include_str!("../../ingame/generated/api.json")).expect("JSON");
    let mut names: Vec<_> = API_VERSIONS
        .iter()
        .flat_map(|version| {
            api[version]["late"]["pages"]
                .as_object()
                .expect("pages")
                .keys()
        })
        .cloned()
        .collect();
    names.sort_unstable();
    names.dedup();
    names
}

async fn look_up(client: &mut Client, name: &str) -> String {
    let response = client.call("read_api", json!({"name": name})).await;
    assert_ne!(response["result"]["isError"], true, "{response}");
    result_text(&response).to_owned()
}

#[tokio::test]
async fn the_api_is_for_the_version_of_the_game() {
    let (daemon, mut client) = start(Tier::Analyst, false).await;
    let list = client.call("read_api", json!({})).await;
    assert!(result_text(&list).starts_with("For Bitburner 3.0.1. No game"));
    let new = json!({"name": "ns.port.read"});

    let _steam = play_version(&daemon, &mut client, "3.0.1").await;
    let error = error_text(&client.call("read_api", new.clone()).await);
    assert_eq!(
        error,
        "`port.read` is new in Bitburner 3.0.2, and this game is version 3.0.1."
    );
    // A late one is like any name that doesn't exist, in every version.
    let late = json!({"name": "singularity.hasExportGameBonus"});
    let error = error_text(&client.call("read_api", late).await);
    assert!(error.contains("There is nothing called"), "{error}");

    let web = play_version(&daemon, &mut client, "3.0.2").await;
    look_up(&mut client, "ns.port.read").await;

    // It's still the same game when only the bridge is there, or nothing.
    drop(web);
    let _bridge = FakeGame::connected(daemon.addr).await;
    look_up(&mut client, "ns.port.read").await;
}

#[tokio::test]
async fn the_api_works_without_a_game() {
    let (_daemon, mut client) = start(Tier::Analyst, false).await;

    let list = client.call("read_api", json!({})).await;
    assert!(result_text(&list).contains("getServerMaxMoney"));
    let hack = look_up(&mut client, "hack").await;
    assert!(hack.starts_with("ns.hack(host"), "{hack}");
    assert!(hack.contains("RAM cost: 0.1 GB"), "{hack}");
    assert!(hack.contains("interface BasicHGWOptions"), "{hack}");
    assert_eq!(look_up(&mut client, "ns.hack()").await, hack);
    let stock = look_up(&mut client, "stock").await;
    assert!(stock.contains("stock.buyStock(sym"), "{stock}");
    assert!(look_up(&mut client, "Server").await.contains("hostname"));
}

#[tokio::test]
async fn a_late_function_looks_like_a_typo() {
    let (_daemon, mut client) = start(Tier::Player, false).await;
    let mut answers = Vec::new();
    for name in [
        "nonsense",
        "singularity",
        "gang.createGang",
        "createGang",
        "hacknet.numHashes",
        "getBitNodeMultipliers",
        "SleeveTask",
    ] {
        let response = client.call("read_api", json!({"name": name})).await;
        answers.push(error_text(&response).replace(name, "NAME"));
    }
    answers.dedup();
    assert_eq!(answers.len(), 1, "{answers:?}");

    let (_daemon, mut client) = start(Tier::Player, true).await;
    look_up(&mut client, "gang.createGang").await;
    look_up(&mut client, "singularity").await;
}

#[tokio::test]
async fn a_name_without_its_group_gets_a_suggestion() {
    let (_daemon, mut client) = start(Tier::Writer, false).await;

    let response = client.call("read_api", json!({"name": "buystock"})).await;

    let error = error_text(&response);
    assert!(error.ends_with("Did you mean stock.buyStock?"), "{error}");
}
