//! The tool catalog: which tools there are, who may use them, and what
//! arguments they take.

use std::collections::BTreeMap;
use std::fmt;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Error, Result, bail, ensure};
use percent_encoding::{NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use rmcp::model::{JsonObject, Tool};
use serde::Deserialize;
use serde_json::Value;

use crate::permission;

const TOOLS_JSON: &str = include_str!("../../tools.json");

/// How much a client may do. Each tier has everything the ones before it do.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, Ord, PartialEq, PartialOrd)]
#[serde(rename_all = "snake_case")]
pub enum Tier {
    /// Reads the game and never changes it.
    #[default]
    Analyst,
    /// Writes files, but leaves running them to the person.
    Writer,
    /// Does whatever a script can.
    Player,
}

impl fmt::Display for Tier {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Analyst => "analyst",
            Self::Writer => "writer",
            Self::Player => "player",
        })
    }
}

impl FromStr for Tier {
    type Err = Error;

    fn from_str(name: &str) -> Result<Self> {
        match name {
            "analyst" => Ok(Self::Analyst),
            "writer" => Ok(Self::Writer),
            "player" => Ok(Self::Player),
            _ => bail!("unknown tier {name}; expected analyst, writer or player"),
        }
    }
}

/// What a session may use, which its shim says when it connects. The default is
/// the least, for a shim that doesn't say.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Session {
    /// What it may do without asking.
    pub tier: Tier,
    /// What it may do once the player allows it, in the game. Its tools show up
    /// either way, or the model wouldn't know that it can ask.
    pub may_ask: Option<Tier>,
    /// Whether the player knows the whole game, so there's nothing to give away.
    pub late_game: bool,
    /// The one folder on this computer that we may read, to copy scripts from.
    pub scripts: Option<PathBuf>,
    /// Whether to copy what changed in that folder before every call to the
    /// game, instead of having `push_script`.
    pub sync: bool,
    /// Whether to install augmentations without asking the player each time.
    pub install_unasked: bool,
}

impl Session {
    pub(crate) fn to_query(&self) -> Result<String> {
        let mut query = format!("tier={}&late_game={}", self.tier, self.late_game);
        if let Some(scripts) = &self.scripts {
            let scripts = scripts.to_str().context("the scripts folder isn't UTF-8")?;
            query += &format!(
                "&scripts={}",
                utf8_percent_encode(scripts, NON_ALPHANUMERIC)
            );
        }
        if let Some(may_ask) = self.may_ask {
            query += &format!("&may_ask={may_ask}");
        }
        if self.sync {
            query += "&sync=true";
        }
        if self.install_unasked {
            query += "&install_unasked=true";
        }
        Ok(query)
    }

    pub(crate) fn from_query(query: &str) -> Result<Self> {
        let mut session = Self::default();
        for pair in query.split('&') {
            match pair.split_once('=') {
                Some(("tier", tier)) => session.tier = tier.parse()?,
                Some(("may_ask", tier)) => session.may_ask = Some(tier.parse()?),
                Some(("late_game", late_game)) => session.late_game = late_game.parse()?,
                Some(("scripts", scripts)) => {
                    let scripts = percent_decode_str(scripts).decode_utf8()?;
                    session.scripts = Some(PathBuf::from(&*scripts));
                }
                Some(("sync", sync)) => session.sync = sync.parse()?,
                Some(("install_unasked", unasked)) => session.install_unasked = unasked.parse()?,
                _ => bail!("unknown setting {pair}"),
            }
        }
        Ok(session)
    }
}

/// Which half answers a tool.
#[derive(Clone, Copy, Default, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum RunsIn {
    #[default]
    Game,
    Daemon,
    /// The daemon answers, with several calls to the game.
    Both,
}

/// What a session has to have before a tool, or one of its arguments, exists
/// for it.
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Needs {
    /// And no sync, which does the same without being asked.
    ScriptsFolder,
    /// It names things that new players shouldn't hear about.
    LateGame,
}

impl Needs {
    fn met_by(&self, session: &Session) -> bool {
        match self {
            Self::ScriptsFolder => session.scripts.is_some() && !session.sync,
            Self::LateGame => session.late_game,
        }
    }
}

/// One entry in `tools.json`: an MCP tool definition and what we add to it.
#[derive(Deserialize)]
struct Definition {
    tier: Tier,
    #[serde(default)]
    runs_in: RunsIn,
    needs: Option<Needs>,
    /// How much longer than other tools it may take.
    #[serde(default)]
    may_take_seconds: u64,
    #[serde(flatten)]
    tool: Tool,
}

/// The tools one client may use.
pub(crate) struct Catalog(Vec<Entry>);

pub(crate) struct Entry {
    pub(crate) tier: Tier,
    pub(crate) tool: Tool,
    pub(crate) runs_in: RunsIn,
    /// Time it gets on top of the usual.
    pub(crate) extra_time: Duration,
    /// Whether it leaves the game as it is.
    pub(crate) only_reads: bool,
    input: InputSchema,
}

/// The part of JSON Schema that we check. A definition that uses any more
/// fails to load, because we'd be promising a check that nobody does.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct InputSchema {
    r#type: ObjectType,
    properties: BTreeMap<String, Property>,
    #[serde(default)]
    required: Vec<String>,
    additional_properties: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum ObjectType {
    Object,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Property {
    r#type: PropertyType,
    /// What it has to be one of, if it's a string and not just any.
    r#enum: Option<Vec<String>>,
    /// What's in the list, if it's an array.
    items: Option<Items>,
    #[serde(rename = "description")]
    _description: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Items {
    r#type: ItemTypes,
}

/// JSON Schema lets a type be one or a list of them.
#[derive(Deserialize)]
#[serde(untagged)]
enum ItemTypes {
    One(ItemType),
    Several(Vec<ItemType>),
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum ItemType {
    String,
    Number,
    Boolean,
}

impl Items {
    fn types(&self) -> &[ItemType] {
        match &self.r#type {
            ItemTypes::One(one) => std::slice::from_ref(one),
            ItemTypes::Several(several) => several,
        }
    }

    fn fit(&self, value: &Value) -> bool {
        self.types().iter().any(|item| match item {
            ItemType::String => value.is_string(),
            ItemType::Number => value.is_number(),
            ItemType::Boolean => value.is_boolean(),
        })
    }

    fn describe(&self) -> String {
        let names: Vec<_> = self
            .types()
            .iter()
            .map(|item| match item {
                ItemType::String => "strings",
                ItemType::Number => "numbers",
                ItemType::Boolean => "booleans",
            })
            .collect();
        format!("a list of {}", names.join(" or "))
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum PropertyType {
    String,
    Number,
    Boolean,
    Array,
}

impl Catalog {
    pub(crate) fn load(session: &Session) -> Result<Self> {
        Self::parse(TOOLS_JSON, session).context("reading tools.json")
    }

    fn parse(json: &str, session: &Session) -> Result<Self> {
        let highest = session.may_ask.unwrap_or_default().max(session.tier);
        let mut entries = Vec::new();
        for definition in serde_json::from_str::<Vec<Definition>>(json)? {
            let mut tool = definition.tool;
            if definition.tier > session.tier
                && let Some(description) = &mut tool.description
            {
                description.to_mut().insert_str(0, permission::NOTICE);
            }
            keep_usable_arguments(Arc::make_mut(&mut tool.input_schema), session)
                .with_context(|| format!("the arguments of {}", tool.name))?;
            let input = InputSchema::new(&tool.input_schema)
                .with_context(|| format!("the inputSchema of {}", tool.name))?;
            let usable = definition.needs.is_none_or(|needs| needs.met_by(session));
            if definition.tier <= highest && usable {
                let only_reads = tool
                    .annotations
                    .as_ref()
                    .is_some_and(|hints| hints.read_only_hint == Some(true));
                entries.push(Entry {
                    tier: definition.tier,
                    tool,
                    runs_in: definition.runs_in,
                    extra_time: Duration::from_secs(definition.may_take_seconds),
                    only_reads,
                    input,
                });
            }
        }
        Ok(Self(entries))
    }

    pub(crate) fn tools(&self) -> Vec<Tool> {
        self.0.iter().map(|entry| entry.tool.clone()).collect()
    }

    pub(crate) fn get(&self, name: &str) -> Option<&Entry> {
        self.0.iter().find(|entry| entry.tool.name == name)
    }
}

/// Take out the arguments this session has no use for, and our `needs` from the
/// others, because clients don't know that.
fn keep_usable_arguments(schema: &mut JsonObject, session: &Session) -> Result<()> {
    let Some(Value::Object(properties)) = schema.get_mut("properties") else {
        return Ok(());
    };
    let mut hidden = Vec::new();
    for (name, property) in properties.iter_mut() {
        let needs = property
            .as_object_mut()
            .and_then(|property| property.remove("needs"));
        if let Some(needs) = needs
            && !serde_json::from_value::<Needs>(needs)?.met_by(session)
        {
            hidden.push(name.clone());
        }
    }
    for name in hidden {
        properties.remove(&name);
    }
    Ok(())
}

impl Entry {
    /// Check arguments against the tool's schema. The error is for a model,
    /// which can fix them and try again.
    pub(crate) fn check(&self, args: &JsonObject) -> Result<()> {
        for name in &self.input.required {
            ensure!(args.contains_key(name), "`{name}` is missing.");
        }
        for (name, value) in args {
            let Some(property) = self.input.properties.get(name) else {
                bail!("There is no argument called `{name}`.");
            };
            let (fits, expected) = match property.r#type {
                PropertyType::String => match &property.r#enum {
                    None => (value.is_string(), "a string".to_owned()),
                    Some(options) => (
                        value
                            .as_str()
                            .is_some_and(|value| options.iter().any(|option| option == value)),
                        format!("one of these: {}", options.join(", ")),
                    ),
                },
                PropertyType::Number => (value.is_number(), "a number".to_owned()),
                PropertyType::Boolean => (value.is_boolean(), "a boolean".to_owned()),
                PropertyType::Array => {
                    let items = property.items.as_ref().context("items is missing")?;
                    let fits = value
                        .as_array()
                        .is_some_and(|values| values.iter().all(|value| items.fit(value)));
                    (fits, items.describe())
                }
            };
            ensure!(fits, "`{name}` has to be {expected}.");
        }
        Ok(())
    }
}

impl InputSchema {
    fn new(schema: &JsonObject) -> Result<Self> {
        let schema: Self = serde_json::from_value(Value::Object(schema.clone()))?;
        let ObjectType::Object = schema.r#type;
        ensure!(
            !schema.additional_properties,
            "additionalProperties has to be false"
        );
        for (name, property) in &schema.properties {
            ensure!(
                property.items.is_some() == (property.r#type == PropertyType::Array),
                "{name} needs items if it's an array, and only then"
            );
            ensure!(
                property.r#enum.is_none() || property.r#type == PropertyType::String,
                "{name} can only have an enum if it's a string"
            );
        }
        for name in &schema.required {
            ensure!(
                schema.properties.contains_key(name),
                "{name} is required but isn't a property"
            );
        }
        Ok(schema)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_schema_we_do_not_fully_check_fails_to_load() {
        let json = r#"[{"tier": "analyst", "name": "t", "inputSchema": {
            "type": "object",
            "properties": {"n": {"type": "number", "description": "", "minimum": 1}},
            "additionalProperties": false
        }}]"#;

        let err = Catalog::parse(json, &Session::default())
            .err()
            .expect("an error");

        assert!(format!("{err:#}").contains("minimum"), "{err:#}");
    }
}
