#!/usr/bin/env python3
"""Author-only fictional sources for the topic-page follow-up; never reads retrieval output or private memory.

Two raw-heavy projects. Each has 60 dated session logs that repeat the project
vocabulary, one living topic page (`dream: true`) that alone states the
consolidated current state, an original plan and a few dated events. Session
details vary deterministically from a fixed seed.
"""
import hashlib
import json
from pathlib import Path
import random
import uuid
from datetime import date, timedelta

ROOT = Path(__file__).resolve().parent / "topic-pages"
DOCS = {}
SESSIONS_PER_PROJECT = 60


def doc(file, title, day, body, kind="note", **metadata):
    DOCS[file] = dict(title=title, date=day, body=body.strip() + "\n", type=kind, **metadata)


# ---------------------------------------------------------------- Quillmoor
QUILL_PEOPLE = ["Bertil", "Ines", "Kofi", "Maren", "Sunniva", "Teo"]
QUILL_ISSUES = [
    "the glare filter needed cleaning twice before the light was even",
    "two volumes had loose spines and were photographed open at ninety degrees",
    "the caption sheet ran out, so captions were typed straight into the batch folder",
    "the right cradle pad slipped and three frames were retaken",
    "the foot pedal double-fired, so every frame was checked by hand",
    "no problems were recorded",
    "a volunteer found pencil marginalia and flagged the pages for a closer caption",
    "the room was cold and the camera battery was swapped halfway through",
    "page numbering in one ledger skipped from 40 to 44; the gap was noted, not repaired",
    "a ribbon marker kept falling into the frame and was clipped back",
]
QUILL_EXTRAS = [
    "The scanned frames were copied to the review folder at the end of the shift.",
    "Captions follow the parish, year and folio pattern from the caption sheet.",
    "Volunteers rotated every forty minutes to keep the page turning careful.",
    "The cradle was wiped down and covered before locking the room.",
    "Volume numbers come from the shelf list, not from the spine labels.",
    "The light meter reading was written on the batch sheet before the first frame.",
]

# ---------------------------------------------------------------- Brackenfold
BRACK_PEOPLE = ["Aster", "Feodor", "Hallie", "Jun", "Noor", "Rufus"]
BRACK_CROPS = ["bean", "pea", "tomato", "lettuce", "squash", "chard", "radish", "kale"]
BRACK_NOTES = [
    "the paper towels dried out overnight and were re-wetted at noon",
    "one tray was knocked over and its count restarted",
    "no problems were recorded",
    "two packets had no harvest year and were counted but marked undated",
    "the warm shelf ran cooler than the thermometer by the window",
    "a donor's handwritten label disagreed with the packet and both were kept",
    "seedlings were counted only once the root was visible",
    "the count sheet was photographed and pinned to the library board",
    "a batch was split because the envelope held two varieties",
    "mice had nibbled one envelope, so those seeds were discarded",
]
BRACK_EXTRAS = [
    "Counts were entered in the germination ledger before the trays were cleaned.",
    "Each lot keeps its donor envelope number through the test.",
    "Ten seeds per lot were laid on damp paper in the warm cupboard.",
    "The trays were labelled with the lot number in pencil, not marker.",
    "Volunteers washed the trays and stacked them to dry for the next test.",
    "Results are counted after seven days unless the packet says otherwise.",
]

SPECIAL_QUILL = {
    date(2026, 9, 14): """
The left cradle hinge cracked during volume 212, so Quillmoor scanning paused for the rest of the afternoon.

Kofi taped the hinge and the volume was returned to the shelf unscanned. Nobody tried to force the cradle open again. The crack is photographed in the batch folder for whoever orders a replacement.
""",
    date(2026, 10, 20): """
The rebound book cradle was ordered from the bindery after two more hinge wobbles. Scanning continued on the old cradle with lighter volumes only, and heavy ledgers were set aside on the waiting shelf.
""",
    date(2026, 11, 3): """
Odile ruled that any Quillmoor ledger with tide marks now goes to the conservator queue instead of the cradle.

Three volumes with tide marks were moved to the conservator shelf during this shift. Volunteers wrote the volume numbers on the conservator list rather than scanning them.
""",
}

SPECIAL_BRACK = {
    date(2026, 10, 2): """
Grey mould was found in the Brackenfold pea drawer, and every pea packet in it was set aside for drying.

Hallie opened the drawer for the weekly count and noticed the smell first. The drawer was emptied, wiped and left open. No pea lot was tested that day.
""",
    date(2026, 10, 19): """
Tomasz decided that Brackenfold bean lots under sixty percent germination are withdrawn from lending until they are retested.

The withdrawn bean envelopes were moved to the back box with a red dot. Swap-day volunteers were told to point borrowers to the tested shelf instead.
""",
}


def quill_session(i, rng, day):
    person = rng.choice(QUILL_PEOPLE)
    start = 30 + i * 18 + rng.randint(0, 6)
    count = rng.randint(9, 22)
    body = f"""
# Quillmoor scan log {i + 1}

{person} ran the Quillmoor ledger scanning shift on the book cradle. Volumes {start} to {start + count - 1} were scanned and captioned, {count} parish ledgers in all; {rng.choice(QUILL_ISSUES)}.

{rng.choice(QUILL_EXTRAS)} {rng.choice(QUILL_EXTRAS)}
"""
    special = SPECIAL_QUILL.get(day)
    if special:
        body = f"""
# Quillmoor scan log {i + 1}

{person} ran the Quillmoor ledger scanning shift on the book cradle.

{special.strip()}
"""
    return body


def brack_session(i, rng, day):
    person = rng.choice(BRACK_PEOPLE)
    crop = rng.choice(BRACK_CROPS)
    lots = rng.randint(3, 9)
    pct = rng.randint(35, 95)
    body = f"""
# Brackenfold germination test {i + 1}

{person} ran the Brackenfold seed library germination test. {lots} lots of {crop} seed were counted on damp paper and {pct} percent of the seeds sprouted on average; {rng.choice(BRACK_NOTES)}.

{rng.choice(BRACK_EXTRAS)} {rng.choice(BRACK_EXTRAS)}
"""
    special = SPECIAL_BRACK.get(day)
    if special:
        body = f"""
# Brackenfold germination test {i + 1}

{person} ran the Brackenfold seed library germination test.

{special.strip()}
"""
    return body


def spaced_days(first, span, specials):
    days = sorted({first + timedelta(days=round(k * span / (SESSIONS_PER_PROJECT - 1))) for k in range(SESSIONS_PER_PROJECT)})
    assert len(days) == SESSIONS_PER_PROJECT
    for special in specials:
        if special in days: continue
        nearest = min((d for d in days if d not in specials), key=lambda d: abs((d - special).days))
        days[days.index(nearest)] = special
    return sorted(days)


def sessions():
    rng = random.Random(20261210)
    quill_days = spaced_days(date(2026, 8, 31), 88, SPECIAL_QUILL)
    brack_days = spaced_days(date(2026, 8, 25), 90, SPECIAL_BRACK)
    for i, day in enumerate(quill_days):
        doc(f"sessions/quillmoor/{day.isoformat()}-scan-log.md", f"Quillmoor scan log {day.isoformat()}", day.isoformat(), quill_session(i, rng, day), "session", tags=["quillmoor", "scanning"])
    for i, day in enumerate(brack_days):
        doc(f"sessions/brackenfold/{day.isoformat()}-germination-test.md", f"Brackenfold germination test {day.isoformat()}", day.isoformat(), brack_session(i, rng, day), "session", tags=["brackenfold", "seed-library"])
    return quill_days, brack_days


QUILL_DAYS, BRACK_DAYS = sessions()

doc("notes/quillmoor/first-plan.md", "Quillmoor scanning first plan", "2026-08-25", """
# How we hoped to run the scanning

The first Quillmoor plan aimed to scan all 2,400 parish ledgers by the end of October on a borrowed flatbed scanner, with every volunteer allowed to publish finished batches.

The flatbed belonged to the library next door and was expected to be free on weekday afternoons. Volunteers would sign up for two-hour shifts on the shared calendar. Nobody had yet handled the heaviest ledgers, and the plan did not say what to do with damaged volumes.
""")

doc("pages/quillmoor/scanning-state.md", "Quillmoor ledger scanning: current state", "2026-11-28", """
# Where Quillmoor ledger scanning stands

This living topic page condenses the Quillmoor scan logs into the current picture for new volunteers. It is a summary; the dated scan logs remain the record of what happened on each shift.

## Progress

As of 2026-11-28, Quillmoor has scanned 1,140 of the 2,400 parish ledgers; the remaining volumes wait for the rebound book cradle ordered in October.

The borrowed flatbed from the first plan was never used for ledgers. Shifts now run on the book cradle, and lighter volumes went first while the hinge was unreliable.

## Who may publish

Volunteers scan and caption Quillmoor ledgers, but only Odile may publish a batch to the public archive.

A finished batch waits in the review folder until Odile checks its captions. A volunteer who finishes a batch should tell Odile rather than move it into the public archive.

## Damaged volumes

Tide-marked or water-damaged ledgers go to the conservator queue rather than the cradle, a rule Odile set in November and will review in January.

## Sources

- [Original plan](../../notes/quillmoor/first-plan.md)
- [Hinge crack](../../sessions/quillmoor/2026-09-14-scan-log.md)
- [Cradle order](../../sessions/quillmoor/2026-10-20-scan-log.md)
- [Conservator rule](../../sessions/quillmoor/2026-11-03-scan-log.md)
""", "page", dream=True, tags=["quillmoor", "scanning"])

doc("notes/brackenfold/first-plan.md", "Brackenfold seed library first plan", "2026-08-18", """
# Opening the seed library

Brackenfold originally planned to lend every donated packet straight away, without a germination test, and let swap-day volunteers decide which seed to put out.

The idea was to fill the drawers quickly from the autumn donation drive. Testing was described as something to add later if borrowers complained. The plan did not name anyone responsible for withdrawing a weak lot.
""")

doc("pages/brackenfold/seed-library-state.md", "Brackenfold seed library: current state", "2026-11-25", """
# Where the Brackenfold seed library stands

This living topic page condenses the Brackenfold germination test logs for swap-day volunteers. It is a summary; the dated test logs remain the record of each count.

## Lending now

As of 2026-11-25, Brackenfold lends 38 tested varieties; the 11 bean lots that failed germination stay withdrawn until the spring retest.

Untested donations wait in the intake box. They are not put out on swap day until they have a germination count.

## Who decides

Tomasz decides which lots are withdrawn or reinstated; swap-day volunteers can record a borrower's request but cannot reinstate a lot.

## Storage

Pea packets are dried and stored in open trays after the October mould, and drawers are checked weekly.

## Sources

- [Original plan](../../notes/brackenfold/first-plan.md)
- [Pea drawer mould](../../sessions/brackenfold/2026-10-02-germination-test.md)
- [Bean withdrawal rule](../../sessions/brackenfold/2026-10-19-germination-test.md)
""", "page", dream=True, tags=["brackenfold", "seed-library"])

QUERIES = []
RUBRIC = []


def case(id, scenario, journey, query, units, depth="normal", route="topic-page"):
    QUERIES.append(dict(id=id, scenario=scenario, journey=journey, split="reserved", query=query, depth=depth))
    rows = [dict(label=label, alternatives=[dict(file=file, required=phrases)]) for label, file, phrases in units]
    RUBRIC.append(dict(id=id, answerability="answerable", units=rows, route=route,
                       relevant=list(dict.fromkeys(file for _, file, _ in units)),
                       interpretation="Fresh topic-page follow-up case; source-bound clauses are mechanical evidence diagnostics, not evaluated answers."))


QS = "pages/quillmoor/scanning-state.md"
BS = "pages/brackenfold/seed-library-state.md"
Q_PROGRESS = "As of 2026-11-28, Quillmoor has scanned 1,140 of the 2,400 parish ledgers; the remaining volumes wait for the rebound book cradle ordered in October."
Q_PUBLISH = "Volunteers scan and caption Quillmoor ledgers, but only Odile may publish a batch to the public archive."
Q_DAMAGE = "Tide-marked or water-damaged ledgers go to the conservator queue rather than the cradle, a rule Odile set in November and will review in January."
B_LENDING = "As of 2026-11-25, Brackenfold lends 38 tested varieties; the 11 bean lots that failed germination stay withdrawn until the spring retest."
B_DECIDES = "Tomasz decides which lots are withdrawn or reinstated; swap-day volunteers can record a borrower's request but cannot reinstate a lot."

# Topic page is the only efficient route: the consolidated state exists nowhere else.
case("quillmoor-topic-orientation", "quillmoor", "orientation", "I'm joining the Quillmoor ledger scanning volunteers. Where does the work stand overall, and who is allowed to publish batches?", [
    ("overall progress", QS, [Q_PROGRESS]), ("publishing authority", QS, [Q_PUBLISH])])
case("quillmoor-topic-current", "quillmoor", "current", "How far along is Quillmoor ledger scanning right now, and what happens to water damaged volumes?", [
    ("overall progress", QS, [Q_PROGRESS]), ("damaged volumes", QS, [Q_DAMAGE])])
case("quillmoor-topic-shallow", "quillmoor", "orientation", "Quillmoor scanning progress", [
    ("overall progress", QS, [Q_PROGRESS])], depth="shallow")
case("brackenfold-topic-orientation", "brackenfold", "orientation", "I'm helping at Brackenfold swap day for the first time. What does the seed library lend at the moment, and who decides about withdrawn lots?", [
    ("lending state", BS, [B_LENDING]), ("decision authority", BS, [B_DECIDES])])
case("brackenfold-topic-current", "brackenfold", "current", "Which Brackenfold seed is available to borrow now, and are the failed bean lots back?", [
    ("lending state", BS, [B_LENDING])])
case("brackenfold-topic-shallow", "brackenfold", "orientation", "Brackenfold seed library overview", [
    ("lending state", BS, [B_LENDING])], depth="shallow")

# Historical and source questions: dated evidence must not be displaced by the topic page.
case("quillmoor-hinge-source", "quillmoor", "historical", "Which Quillmoor scan session first recorded the cradle hinge crack, and what did it say?", [
    ("dated event", "sessions/quillmoor/2026-09-14-scan-log.md", ["The left cradle hinge cracked during volume 212, so Quillmoor scanning paused for the rest of the afternoon."])], route="dated-evidence")
case("quillmoor-original-plan", "quillmoor", "historical", "What did the first Quillmoor scanning plan aim for, and on what equipment, before the cradle work began?", [
    ("original plan", "notes/quillmoor/first-plan.md", ["The first Quillmoor plan aimed to scan all 2,400 parish ledgers by the end of October on a borrowed flatbed scanner, with every volunteer allowed to publish finished batches."])], route="dated-evidence")
case("quillmoor-conservator-ruling", "quillmoor", "historical", "When Odile first ruled on tide marked Quillmoor ledgers, what exactly did the scan log record?", [
    ("dated ruling", "sessions/quillmoor/2026-11-03-scan-log.md", ["Odile ruled that any Quillmoor ledger with tide marks now goes to the conservator queue instead of the cradle."])], route="dated-evidence")
case("brackenfold-mould-source", "brackenfold", "historical", "What did the 2026-10-02 Brackenfold germination test note about the pea drawer?", [
    ("dated event", "sessions/brackenfold/2026-10-02-germination-test.md", ["Grey mould was found in the Brackenfold pea drawer, and every pea packet in it was set aside for drying."])], route="dated-evidence")
case("brackenfold-original-plan", "brackenfold", "historical", "Before any germination testing, how did Brackenfold plan to lend donated seed?", [
    ("original plan", "notes/brackenfold/first-plan.md", ["Brackenfold originally planned to lend every donated packet straight away, without a germination test, and let swap-day volunteers decide which seed to put out."])], route="dated-evidence")
case("brackenfold-withdrawal-rule", "brackenfold", "historical", "Brackenfold bean withdrawal decision in the germination logs", [
    ("dated decision", "sessions/brackenfold/2026-10-19-germination-test.md", ["Tomasz decided that Brackenfold bean lots under sixty percent germination are withdrawn from lending until they are retested."])], depth="deep", route="dated-evidence")


def main():
    ROOT.mkdir(exist_ok=True)
    namespace = uuid.UUID("5d3c6c8e-0b7d-4d0e-9a51-2a7fd1c4b812")
    for file, data in DOCS.items():
        destination = ROOT / "corpus" / file
        destination.parent.mkdir(parents=True, exist_ok=True)
        metadata = dict(id="mem_" + str(uuid.uuid5(namespace, file)), title=data["title"], type=data["type"],
                        date=data["date"], created_at=data["date"])
        metadata.update({k: v for k, v in data.items() if k not in {"body", "title", "type", "date"}})
        frontmatter = "---\n" + "\n".join(f"{key}: {json.dumps(value, ensure_ascii=False)}" for key, value in metadata.items()) + "\n---\n"
        destination.write_text(frontmatter + data["body"], encoding="utf8")
    for name, value in (("queries.json", QUERIES), ("rubric.json", RUBRIC)):
        (ROOT / name).write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
    sessions = [f for f in DOCS if f.startswith("sessions/")]
    assert len(sessions) == 2 * SESSIONS_PER_PROJECT, len(sessions)
    assert len(QUERIES) == 12 and len({q["id"] for q in QUERIES}) == 12
    for row in RUBRIC:
        for unit in row["units"]:
            for alt in unit["alternatives"]:
                text = " ".join(DOCS[alt["file"]]["body"].split())
                for phrase in alt["required"]:
                    assert " ".join(phrase.split()) in text, (row["id"], phrase)
                    # A topic-page clause must exist only on its topic page.
                    if row["route"] == "topic-page":
                        others = [f for f, d in DOCS.items() if f != alt["file"] and " ".join(phrase.split()) in " ".join(d["body"].split())]
                        assert not others, (row["id"], others)
    manifest = [{"path": str(p.relative_to(ROOT)), "bytes": p.stat().st_size,
                 "sha256": hashlib.sha256(p.read_bytes()).hexdigest()}
                for p in sorted(ROOT.rglob("*")) if p.is_file() and p.name != "AUTHOR-FREEZE.json"]
    (ROOT / "AUTHOR-FREEZE.json").write_text(json.dumps({"pages": len(DOCS), "queries": len(QUERIES), "files": manifest,
        "digest": hashlib.sha256(json.dumps(manifest, separators=(",", ":")).encode()).hexdigest()}, indent=2) + "\n")


if __name__ == "__main__":
    main()
