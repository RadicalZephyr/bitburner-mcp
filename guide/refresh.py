#!/usr/bin/env python3
"""Copy the game's own docs into the guide, cleaned up for a new player.

    python3 guide/refresh.py ../bitburner-src

Check out the release the game runs first. The pages in `early/` are what a new
player's model can read, so nothing in them may hint at what comes later. The
tests in `mcp-server/tests/guide.rs` check that. `early/about/` is ours, and
stays as it is.
"""

import re
import shutil
import subprocess
import sys
from pathlib import Path

GUIDE = Path(__file__).parent
DOCS = "src/Documentation/doc/en"

EARLY = ["help", "basic", "programming"]
LATE = ["advanced"]

# Lines to drop from the early pages, or to replace with one of ours. Each has to
# match exactly one line, so that one that changed upstream gets looked at again.
CUTS = {
    "basic/factions": {"endgame content": "", "faction_list.md": ""},
    "basic/hacknet_nodes": {"hacknetservers.md": ""},
    "basic/infiltration": {
        "An endgame stat": "",
        "An endgame multiplier": "",
        "endgame stat mentioned": "",
    },
    "help/faq": {"endgame ability": "Use `backdoor` in the terminal instead.\n"},
    "help/getting_started": {"entire scope or storyline": ""},
    "programming/offlineandbonustime": {
        "in the BitVerse": "The scripts you write and run in the game are real, working JavaScript.\n"
    },
}

LINK = re.compile(r"(!?)\[([^\]]*)\]\(([^)\s]+)\)")


def main():
    source = Path(sys.argv[1])
    docs = source / DOCS
    release = subprocess.run(
        ["git", "-C", source, "describe", "--tags"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()

    sections = {"early": EARLY, "late": LATE}
    pages = {
        str(path.relative_to(docs).with_suffix("")): section
        for section, folders in sections.items()
        for folder in folders
        for path in sorted((docs / folder).rglob("*.md"))
    }
    for section, folders in sections.items():
        for folder in folders:
            shutil.rmtree(GUIDE / section / folder, ignore_errors=True)
    for page, section in pages.items():
        text = (docs / f"{page}.md").read_text()
        if section == "early":
            text = cut(page, text)
        text = LINK.sub(lambda link: relink(link, page, pages), text)
        if not text.startswith("#"):
            # The list of pages shows the first line.
            text = f"# {Path(page).name.capitalize()}\n\n{text}"
        target = GUIDE / section / f"{page}.md"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)

    shutil.copy(source / "license.txt", GUIDE / "LICENSE")
    (GUIDE / "VERSION").write_text(f"{release}\n")
    print(f"copied {len(pages)} pages from {release}")


def cut(page, text):
    lines = text.splitlines(keepends=True)
    for phrase, ours in CUTS.get(page, {}).items():
        found = [line for line in lines if phrase in line]
        if len(found) != 1:
            sys.exit(f"{page}: expected one line with {phrase!r}, found {len(found)}")
        lines[lines.index(found[0])] = ours
    return "".join(lines)


def relink(link, page, pages):
    """Point a link at the page's name in the guide, or leave only its text."""
    image, text, target = link.groups()
    if image:
        return ""
    if "://" in target:
        return link[0]
    path = (Path("/") / Path(page).parent / target.split("#")[0]).resolve()
    name = str(path.relative_to("/")).removesuffix(".md")
    if name not in pages or (pages[page] == "early" and pages[name] == "late"):
        return text
    return f"[{text}]({name})"


if __name__ == "__main__":
    main()
