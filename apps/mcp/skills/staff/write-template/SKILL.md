---
name: write-template
description: Write a new contract template or improve an existing one in OpenCLM. Use when the person wants a reusable contract, asks to turn a document or past agreement into a template, or wants clauses added to or changed in a template.
---

# Write or improve a template

A template is used many times by people who may not read it closely. It has to be complete, consistent and safe to fill in.

## Before writing

1. Call `list_templates`, and read related ones with `get_template`. Match the company's existing structure, defined terms, numbering and tone.
2. Call `get_positions`. Write each `standard` that fits this type of contract into the clauses. If several companies are possible, ask which one first. The other party reads templates, so a `fallback`, a `never` or a note about them must not appear in the text.
3. If the person wants a change, work from the latest version of that template. Change what was asked and keep every other word. A rewrite nobody asked for has to be reviewed from scratch.
4. Ask, in one message, for what decides the content: purpose, which side the company is on, governing law, one-off or ongoing, and any terms that must or must not appear. Do not ask what the positions already answer.

`create_template` saves **text** templates only. If the source is a Word file with formatting the person wants to keep, or the existing template has a Word file, they import the new version under Templates in the web app instead. Saving text under that key would replace a formatted template with plain text for every new agreement. Do not do that unless they ask for it.

## Placeholders

| Placeholder | Filled with |
| --- | --- |
| `{{sender.legal_name}}`, `{{sender.business_address}}` | The company's own details |
| `{{counterparty.legal_name}}`, `{{counterparty.business_address}}` | The other party's details |
| `{{signature_blocks}}` | The signature section. Put it once, on its own line, at the end |
| `{{custom.project_name}}` | Any detail that changes per agreement |

- Custom names use lowercase letters, digits and underscores. Name them so that someone who has not read the contract knows what to enter: `{{custom.monthly_fee_usd}}`, not `{{custom.amount}}`.
- Use one name for one fact everywhere, so that it is asked for once.
- Use a placeholder, never `____` or `[insert]`. The app asks for placeholders and cannot ask for blanks.
- Signature placeholders such as `{{sender.signature}}` work only in Word templates.

## Drafting standard

- Title in capitals, then numbered clauses with short headings. Plain text only: no Markdown.
- Define each capitalised term once, where it is first used, and use it the same way after that. Remove definitions nothing uses.
- One obligation per sentence: who must do what, by when. "Shall" or "must" for duties, "may" for rights.
- State periods and amounts exactly. Avoid "promptly" or "reasonable" where a number is possible.
- Check every cross-reference after any change to the numbering.
- Cover what this type of contract needs. Usually: parties, purpose, each side's duties, payment, term and termination, confidentiality, intellectual property, data protection, liability, insurance or indemnity where relevant, what survives the end, notices, assignment, governing law and disputes, entire agreement, amendments, signatures.
- If neither the person nor `get_positions` gives a position on something important, such as a liability cap, do not pick one silently. Make it a placeholder or ask.

## Save

1. Show the person the text, or for a change only the altered clauses as before and after, and get their yes.
2. Call `create_template`. A new `key` makes a new template. An existing `key` publishes the next version for all new agreements; agreements already made keep the version they started with.
3. Read it back with `get_template` and check the placeholders and the numbering.
4. Tell the person the name and version, the details it will ask for each time, and which clauses follow the company's positions, and which a lawyer should check before first use. You are drafting, not certifying that it is enforceable.
