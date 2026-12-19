---
name: adr-verbatim
description: Record a decision as a short architecture decision record under docs/adr with the owner's words kept exactly as given. Use when a decision changes how the code is built and a later reader needs to know why.
---

# ADR, verbatim

An ADR keeps the reason for a decision next to the code it shapes. The owner's words go in unchanged.

1. Read `GLOSSARY.md` and the records in `docs/adr/` that touch the area, so the new record uses the project's words and does not repeat one.
2. Take the next number: the highest `docs/adr/NNNN-*.md` plus one, four digits, then a short lower-case name joined by `-`.
3. Write the record with these parts, short and plain:
   - A title that states the decision.
   - `Status:` proposed, accepted or superseded by a numbered record.
   - **Context:** what forced the choice.
   - **Decision:** what was chosen.
   - **Owner's words:** the answer quoted exactly as given, typos kept, in a quote block. Never tidy, shorten or paraphrase it.
   - **Consequences:** what becomes easier, what becomes harder, what was ruled out.
4. When a record is replaced, mark the old one `superseded by NNNN` and leave its text alone.
5. Commit it with the change it explains.
