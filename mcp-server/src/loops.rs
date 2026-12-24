//! Finds loops that would freeze the game.
//!
//! All scripts share one thread with the game, and only an `await` gives it a
//! turn. So a loop that never ends, and can go round without one, stops
//! everything (`frozen.rs`). A loop with a way out is left alone, because those
//! are nearly always fine: in 414 real scripts, all of the eight without an
//! `await` were. The same goes for one that keeps calling the game while that
//! says yes, unless it does nothing but look.

use std::path::Path;

use oxc_allocator::Allocator;
use oxc_ast::ast::{
    ArrowFunctionExpression, AwaitExpression, BreakStatement, CallExpression, Class,
    ConditionalExpression, ContinueStatement, DoWhileStatement, Expression, ForInStatement,
    ForOfStatement, ForStatement, Function, LogicalExpression, ReturnStatement, Statement,
    SwitchStatement, ThrowStatement, WhileStatement, YieldExpression,
};
use oxc_ast_visit::{Visit, walk};
use oxc_parser::Parser;
use oxc_span::{SourceType, Span};
use oxc_syntax::scope::ScopeFlags;

/// Above a loop, this says that it's fine. It's what the game's editor takes.
const IGNORE: &str = "@ignore-infinite";

/// `ns` functions that do nothing for a script that doesn't wait for them.
const SLOW: [&str; 5] = ["sleep", "asleep", "hack", "grow", "weaken"];

/// The most loops to describe.
const MAX: usize = 3;

/// What's wrong with a script, for a model. Nothing, if it isn't a script, if
/// it can't be read, or if it looks fine.
pub(crate) fn problem(path: &str, code: &str) -> Option<String> {
    let source_type = match Path::new(path).extension()?.to_str()? {
        "js" | "jsx" => SourceType::jsx(),
        "ts" => SourceType::ts(),
        "tsx" => SourceType::tsx(),
        _ => return None,
    };
    describe(&find(code, source_type), 0)
}

/// The same for the body of an async function.
pub(crate) fn problem_in_body(code: &str) -> Option<String> {
    let script = format!("async function main(ns) {{\n{code}\n}}");
    describe(&find(&script, SourceType::jsx()), 1)
}

/// What to say about a script that's saved now, and shouldn't be started.
pub(crate) fn note(path: &str, code: &str) -> Option<String> {
    let problem = problem(path, code)?;
    Some(format!(
        "`{path}` is saved, but it would probably freeze the game, so don't start it like this. \
         {problem}"
    ))
}

#[derive(Debug, Eq, PartialEq)]
struct Finding {
    line: usize,
    why: Why,
}

#[derive(Debug, Eq, PartialEq)]
enum Why {
    /// There's no `await` in it, but maybe a call in this line that needs one.
    NoAwait(Option<(usize, String)>),
    /// It can go round without getting to the first one, in this line.
    Skipped(usize),
    /// It waits for the game to change, which can't happen meanwhile.
    OnlyLooks,
}

fn describe(findings: &[Finding], lines_before: usize) -> Option<String> {
    if findings.is_empty() {
        return None;
    }
    let loops: Vec<_> = findings
        .iter()
        .take(MAX)
        .map(|Finding { line, why }| {
            let line = line - lines_before;
            match why {
                Why::NoAwait(None) => {
                    format!("The loop in line {line} never ends, and has no `await` in it.")
                }
                Why::NoAwait(Some((call, name))) => format!(
                    "The loop in line {line} never ends, and has no `await` in it. `{name}` in \
                     line {} needs one in front of it.",
                    call - lines_before
                ),
                Why::Skipped(at) => format!(
                    "The loop in line {line} never ends, and can go round without getting to an \
                     `await`: the first is in line {}, and something skips it.",
                    at - lines_before
                ),
                Why::OnlyLooks => format!(
                    "The loop in line {line} waits for the game to change, but without an `await` \
                     the game stands still, so it never does."
                ),
            }
        })
        .collect();
    Some(format!(
        "{} Every way round a loop has to get to an `await`, for example `await ns.sleep(1000)`. \
         If you're sure that a loop is fine, put `// {IGNORE}` in the line above it.",
        loops.join(" ")
    ))
}

fn find(code: &str, source_type: SourceType) -> Vec<Finding> {
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, code, source_type).parse();
    // The game has better words for those.
    if parsed.diagnostics.has_errors() {
        return Vec::new();
    }
    let mut finder = Finder {
        code,
        findings: Vec::new(),
    };
    finder.visit_program(&parsed.program);
    finder.findings
}

struct Finder<'c> {
    code: &'c str,
    findings: Vec<Finding>,
}

impl Finder<'_> {
    fn line(&self, span: Span) -> usize {
        self.code[..span.start as usize].matches('\n').count() + 1
    }

    fn is_ignored(&self, span: Span) -> bool {
        let before = self.code[..span.start as usize].trim_end();
        let line = before.rsplit('\n').next().unwrap_or_default().trim_start();
        line.strip_prefix("//")
            .is_some_and(|comment| comment.trim_start().starts_with(IGNORE))
    }

    /// `each_time` is what else runs every time round.
    fn check<'a>(
        &mut self,
        span: Span,
        test: Option<&Expression<'a>>,
        each_time: Option<&Expression<'a>>,
        body: &Statement<'a>,
    ) {
        let parts = [test, each_time];
        if self.is_ignored(span) || parts.into_iter().flatten().any(pauses) || !ways(body).goes_on()
        {
            return;
        }
        let forever = test.is_none_or(is_true);
        let mut inside = Inside::default();
        inside.visit_statement(body);
        let why = if forever && !inside.exits {
            match inside.awaits {
                Some(at) => Why::Skipped(self.line(at)),
                None => Why::NoAwait(
                    inside
                        .slow
                        .map(|(at, name)| (self.line(at), format!("ns.{name}"))),
                ),
            }
        } else if !forever && test.is_some_and(only_looks) && each_time.is_none() && is_idle(body) {
            Why::OnlyLooks
        } else {
            return;
        };
        self.findings.push(Finding {
            line: self.line(span),
            why,
        });
    }
}

impl<'a> Visit<'a> for Finder<'_> {
    fn visit_while_statement(&mut self, it: &WhileStatement<'a>) {
        self.check(it.span, Some(&it.test), None, &it.body);
        walk::walk_while_statement(self, it);
    }

    fn visit_do_while_statement(&mut self, it: &DoWhileStatement<'a>) {
        self.check(it.span, Some(&it.test), None, &it.body);
        walk::walk_do_while_statement(self, it);
    }

    fn visit_for_statement(&mut self, it: &ForStatement<'a>) {
        self.check(it.span, it.test.as_ref(), it.update.as_ref(), &it.body);
        walk::walk_for_statement(self, it);
    }
}

fn is_true(test: &Expression) -> bool {
    match test.without_parentheses() {
        Expression::BooleanLiteral(literal) => literal.value,
        Expression::NumericLiteral(literal) => literal.value != 0.0,
        _ => false,
    }
}

/// How a statement can end without having paused.
#[derive(Clone, Copy, Default)]
struct Ways {
    /// Whatever comes after it runs.
    next: bool,
    /// The loop around it goes round again.
    again: bool,
    /// The loop or `switch` around it ends.
    end: bool,
}

impl Ways {
    const NEXT: Self = Self {
        next: true,
        again: false,
        end: false,
    };
    const NONE: Self = Self {
        next: false,
        again: false,
        end: false,
    };

    /// Whether a loop with this body can go round without pausing.
    fn goes_on(self) -> bool {
        self.next || self.again
    }

    fn or(self, other: Self) -> Self {
        Self {
            next: self.next || other.next,
            again: self.again || other.again,
            end: self.end || other.end,
        }
    }
}

fn ways(statement: &Statement) -> Ways {
    match statement {
        Statement::BlockStatement(block) => all(&block.body),
        Statement::IfStatement(it) => {
            if pauses(&it.test) {
                Ways::NONE
            } else {
                ways(&it.consequent).or(it.alternate.as_ref().map_or(Ways::NEXT, ways))
            }
        }
        // With a label they leave more than one loop, which counts as a way out.
        Statement::ContinueStatement(it) => Ways {
            again: it.label.is_none(),
            ..Ways::NONE
        },
        Statement::BreakStatement(it) => Ways {
            end: it.label.is_none(),
            ..Ways::NONE
        },
        Statement::ReturnStatement(_) | Statement::ThrowStatement(_) => Ways::NONE,
        Statement::LabeledStatement(it) => ways(&it.body),
        Statement::TryStatement(it) => {
            if let Some(last) = &it.finalizer
                && !all(&last.body).next
            {
                return Ways::NONE;
            }
            // What throws before the `await` could get around it through the
            // `catch`, but that would be a guess about every call.
            all(&it.block.body)
        }
        Statement::SwitchStatement(it) => {
            if pauses(&it.discriminant) {
                return Ways::NONE;
            }
            // Each case goes on with the next one unless it ends.
            let mut found = Ways::NONE;
            let mut following = Ways::NEXT;
            for case in it.cases.iter().rev() {
                let mut here = all(&case.consequent);
                if here.next {
                    here = Ways {
                        next: false,
                        ..here
                    }
                    .or(following);
                }
                following = here;
                found = found.or(here);
            }
            let default = it.cases.iter().any(|case| case.test.is_none());
            Ways {
                next: found.next || found.end || !default,
                again: found.again,
                end: false,
            }
        }
        Statement::WhileStatement(it) => {
            after_loop(pauses(&it.test), is_true(&it.test), ways(&it.body))
        }
        Statement::DoWhileStatement(it) => {
            let body = ways(&it.body);
            Ways {
                next: body.end || (body.goes_on() && !pauses(&it.test) && !is_true(&it.test)),
                ..Ways::NONE
            }
        }
        Statement::ForStatement(it) => after_loop(
            it.test.as_ref().is_some_and(pauses),
            it.test.as_ref().is_none_or(is_true),
            ways(&it.body),
        ),
        Statement::ForOfStatement(it) if it.r#await || pauses(&it.right) => Ways::NONE,
        // They can have nothing to go through.
        Statement::ForOfStatement(_) | Statement::ForInStatement(_) => Ways::NEXT,
        other => {
            let mut pause = Pause::default();
            pause.visit_statement(other);
            if pause.found { Ways::NONE } else { Ways::NEXT }
        }
    }
}

fn after_loop(test_pauses: bool, forever: bool, body: Ways) -> Ways {
    Ways {
        next: !test_pauses && (!forever || body.end),
        ..Ways::NONE
    }
}

fn all(statements: &[Statement]) -> Ways {
    let mut found = Ways::NONE;
    for statement in statements {
        let here = ways(statement);
        found = found.or(Ways {
            next: false,
            ..here
        });
        if !here.next {
            return found;
        }
    }
    Ways {
        next: true,
        ..found
    }
}

/// Whether an expression always gets to an `await`, or to a `yield`, which
/// leaves it to someone else to go on.
fn pauses(expression: &Expression) -> bool {
    let mut pause = Pause::default();
    pause.visit_expression(expression);
    pause.found
}

#[derive(Default)]
struct Pause {
    found: bool,
}

impl<'a> Visit<'a> for Pause {
    fn visit_await_expression(&mut self, _: &AwaitExpression<'a>) {
        self.found = true;
    }

    fn visit_yield_expression(&mut self, _: &YieldExpression<'a>) {
        self.found = true;
    }

    fn visit_logical_expression(&mut self, it: &LogicalExpression<'a>) {
        self.visit_expression(&it.left);
    }

    fn visit_conditional_expression(&mut self, it: &ConditionalExpression<'a>) {
        self.visit_expression(&it.test);
        self.found |= pauses(&it.consequent) && pauses(&it.alternate);
    }

    // What's in these doesn't run here.
    fn visit_function(&mut self, _: &Function<'a>, _: ScopeFlags) {}
    fn visit_arrow_function_expression(&mut self, _: &ArrowFunctionExpression<'a>) {}
    fn visit_class(&mut self, _: &Class<'a>) {}
}

/// What there is in the body of a loop, wherever it is.
#[derive(Default)]
struct Inside {
    /// The first `await`.
    awaits: Option<Span>,
    /// Whether something leaves the loop.
    exits: bool,
    /// The first call that needs an `await`, and what it calls.
    slow: Option<(Span, String)>,
    /// How many loops and `switch`es we're in that a `break` could be about.
    breakable: usize,
}

impl<'a> Visit<'a> for Inside {
    fn visit_await_expression(&mut self, it: &AwaitExpression<'a>) {
        self.awaits.get_or_insert(it.span);
        walk::walk_await_expression(self, it);
    }

    fn visit_break_statement(&mut self, it: &BreakStatement<'a>) {
        self.exits |= self.breakable == 0 || it.label.is_some();
    }

    fn visit_continue_statement(&mut self, it: &ContinueStatement<'a>) {
        self.exits |= it.label.is_some();
    }

    fn visit_return_statement(&mut self, _: &ReturnStatement<'a>) {
        self.exits = true;
    }

    fn visit_throw_statement(&mut self, _: &ThrowStatement<'a>) {
        self.exits = true;
    }

    fn visit_yield_expression(&mut self, _: &YieldExpression<'a>) {
        // Whoever asks for the next one can stop doing that.
        self.exits = true;
    }

    fn visit_call_expression(&mut self, it: &CallExpression<'a>) {
        if let Some(name) = ns_function(it) {
            // These end the script.
            self.exits |= ["exit", "spawn"].contains(&name);
            if SLOW.contains(&name) && self.slow.is_none() {
                self.slow = Some((it.span, name.to_owned()));
            }
        }
        walk::walk_call_expression(self, it);
    }

    fn visit_while_statement(&mut self, it: &WhileStatement<'a>) {
        self.breakable += 1;
        walk::walk_while_statement(self, it);
        self.breakable -= 1;
    }

    fn visit_do_while_statement(&mut self, it: &DoWhileStatement<'a>) {
        self.breakable += 1;
        walk::walk_do_while_statement(self, it);
        self.breakable -= 1;
    }

    fn visit_for_statement(&mut self, it: &ForStatement<'a>) {
        self.breakable += 1;
        walk::walk_for_statement(self, it);
        self.breakable -= 1;
    }

    fn visit_for_of_statement(&mut self, it: &ForOfStatement<'a>) {
        self.breakable += 1;
        walk::walk_for_of_statement(self, it);
        self.breakable -= 1;
    }

    fn visit_for_in_statement(&mut self, it: &ForInStatement<'a>) {
        self.breakable += 1;
        walk::walk_for_in_statement(self, it);
        self.breakable -= 1;
    }

    fn visit_switch_statement(&mut self, it: &SwitchStatement<'a>) {
        self.breakable += 1;
        walk::walk_switch_statement(self, it);
        self.breakable -= 1;
    }

    fn visit_function(&mut self, _: &Function<'a>, _: ScopeFlags) {}
    fn visit_arrow_function_expression(&mut self, _: &ArrowFunctionExpression<'a>) {}
    fn visit_class(&mut self, _: &Class<'a>) {}
}

/// The `x` in `ns.x()`, or in something like `ns.a.x()`.
fn ns_function<'a>(call: &CallExpression<'a>) -> Option<&'a str> {
    let Expression::StaticMemberExpression(member) = &call.callee else {
        return None;
    };
    let mut object = &member.object;
    while let Expression::StaticMemberExpression(inner) = object {
        object = &inner.object;
    }
    matches!(object, Expression::Identifier(name) if name.name == "ns")
        .then(|| member.property.name.as_str())
}

/// Whether a test asks the game something, and does nothing else.
fn only_looks(test: &Expression) -> bool {
    let mut calls = Calls::default();
    calls.visit_expression(test);
    calls.looks > 0 && calls.others == 0
}

/// Whether a body does nothing, except maybe print.
fn is_idle(body: &Statement) -> bool {
    match body {
        Statement::EmptyStatement(_) => true,
        Statement::BlockStatement(block) => block.body.iter().all(is_idle),
        Statement::ExpressionStatement(it) => matches!(
            &it.expression,
            Expression::CallExpression(call)
                if ns_function(call).is_some_and(|name| ["print", "tprint"].contains(&name))
        ),
        _ => false,
    }
}

#[derive(Default)]
struct Calls {
    /// Calls that only ask the game something.
    looks: usize,
    /// Anything else that could change what the test sees.
    others: usize,
}

impl<'a> Visit<'a> for Calls {
    fn visit_call_expression(&mut self, it: &CallExpression<'a>) {
        let looks = ns_function(it).is_some_and(|name| {
            ["get", "is", "has"]
                .iter()
                .any(|start| name.starts_with(start))
                || ["fileExists", "scan", "ps", "peek"].contains(&name)
        });
        if looks {
            self.looks += 1;
        } else {
            self.others += 1;
        }
        walk::walk_call_expression(self, it);
    }

    fn visit_assignment_expression(&mut self, _: &oxc_ast::ast::AssignmentExpression<'a>) {
        self.others += 1;
    }

    fn visit_update_expression(&mut self, _: &oxc_ast::ast::UpdateExpression<'a>) {
        self.others += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The lines of the loops it finds in the body of a script.
    fn lines(body: &str) -> Vec<usize> {
        find(
            &format!("export async function main(ns) {{\n{body}\n}}"),
            SourceType::jsx(),
        )
        .iter()
        .map(|finding| finding.line - 1)
        .collect()
    }

    #[test]
    fn finds_loops_that_freeze_the_game() {
        for body in [
            "while (true) {}",
            "while (true) { ns.hack(t); }",
            "for (;;) { ns.print('x'); }",
            "for (let i = 0; ; i++) { ns.print(i); }",
            "do { ns.sleep(5); } while (true);",
            "while (1) if (ns.getHackingLevel() > 5) await ns.hack(t);",
            "while (true) { if (rich) { await ns.hack(t); } }",
            "while (true) { if (!ready) continue; await ns.sleep(9); }",
            "while (true) { try { if (a) await ns.hack(t); } catch {} }",
            "while (true) { ready && await ns.hack(t); }",
            "while (true) { for (const t of targets) await ns.hack(t); }",
            "while (true) { for (const t of targets) if (t) break; }",
            "while (true) { switch (a) { case 1: await ns.hack(t); break; case 2: break; } }",
            "while (true) { setTimeout(async () => { await x(); }); }",
            "while (ns.isRunning(5)) {}",
            "while (ns.getServerMoneyAvailable(t) < 5);",
            "while (ns.scan().length < 5) { ns.print('waiting'); }",
        ] {
            assert_eq!(lines(body), [1], "{body}");
        }
    }

    #[test]
    fn leaves_the_others_alone() {
        for body in [
            "while (true) { await ns.sleep(1); }",
            "while (true) { if (a) await ns.hack(t); else await ns.grow(t); }",
            "while (true) { if (!a) { await ns.sleep(1); continue; } await ns.hack(t); }",
            "while (true) { try { await ns.hack(t); } catch {} }",
            "while (true) { try { work(); } finally { await ns.sleep(1); } }",
            "while (true) { const x = await next(); if (x) continue; }",
            "while (true) { switch (a) { case 1: await b(); break; default: await c(); } }",
            "while (true) { switch (a) { case 1: case 2: await b(); break; default: await c(); } }",
            "while (true) { do { await ns.sleep(1); } while (busy); }",
            "while (await more()) {}",
            "for (;; await ns.sleep(1)) {}",
            // With a way out.
            "while (true) { const x = queue.shift(); if (!x) break; }",
            "while (true) { if (done()) return; }",
            "while (true) { if (done()) throw x; }",
            "while (true) { if (done()) ns.exit(); }",
            "out: while (true) { for (const t of a) if (t) break out; }",
            "function* all() { while (true) { yield port.read(); } }",
            // They get somewhere by themselves.
            "while (ram * 2 <= ns.cloud.getRamLimit()) ram *= 2;",
            "while (ns.hacknet.numNodes() < 4 && ns.hacknet.purchaseNode() >= 0);",
            "while (ns.singularity.purchaseAugmentation(f, a)) levels++;",
            "while (i < 5) i++;",
            // Told that it's fine.
            "// @ignore-infinite\nwhile (true) {}",
            "  //@ignore-infinite: it counts\n\n  while (true) {}",
            // The game says what's wrong with it.
            "while (true) {",
        ] {
            assert_eq!(lines(body), [0; 0], "{body}");
        }
    }

    #[test]
    fn says_where_and_why() {
        let code = "export async function main(ns) {\n  while (true) {\n    if (a) {\n      await \
                    ns.hack(t);\n    }\n  }\n}";
        let skipped = problem("a.js", code).expect("a problem");
        assert!(skipped.contains("loop in line 2"), "{skipped}");
        assert!(skipped.contains("the first is in line 4"), "{skipped}");

        // Lines are the ones the model sent.
        let forgot = problem_in_body("while (true) {\n  ns.sleep(5);\n}").expect("a problem");
        assert!(forgot.contains("loop in line 1"), "{forgot}");
        assert!(
            forgot.contains("`ns.sleep` in line 2 needs one"),
            "{forgot}"
        );

        let typed = "let x: number = 1;\nwhile (true) { x++; }";
        assert!(problem("a.ts", typed).is_some());
        assert!(problem("a.txt", typed).is_none());
        assert!(problem("notes", typed).is_none());
    }
}
