---
name: draft-agreement
description: Create a draft agreement from one of the company's templates in OpenCLM. Use when the person wants to draft, prepare, start or send a contract, NDA, services agreement, teaming agreement or similar with a named party, even if they do not mention a template.
---

# Draft an agreement

The goal is a draft the person can send without fixing anything: right template, right legal names, no accidental blanks.

## 1. Settle who and what

1. Call `whoami`. If the person belongs to several companies and has not said which one is contracting, ask. Pass that `entityId` in every later call.
2. Call `list_agreements` with `search` set to the other party's name. If there is already a draft or an open agreement for the same purpose, say so before making another.
3. Call `get_positions` with that company. These are the terms the company wants in every contract.
4. Call `list_templates`. Choose by purpose, not by name alone, and read the choice with `get_template`. If two could fit, say in one line what differs and recommend one. If none fits, say so and offer to write one (skill `write-template`). Never bend an unrelated template to fit.

## 2. Collect every detail before creating

Read the whole template and list what it needs:

- **The other party**: exact legal name including Ltd, LLC, Inc. or GmbH; business address; the name, email and title of each signatory.
- **The template's own details**: every `{{custom.name}}` in its text.
- **Options in the wording**: bracketed choices, "select one", exhibits to be attached.

Take values from what the person said, from earlier agreements with the same party, or from documents they gave you. Tell the person where you got anything they did not say themselves. Ask for everything still missing in **one** message, as a short list.

Never invent a legal name, address, price, date, jurisdiction or signatory. A trading name is not a legal name: if you only have "Acme", ask. If a missing detail really should stay open, pass it as an empty value, and it becomes a blank line.

Write values as they should read in the sentence around them:

- Dates in full, such as "December 29, 2026", unless the template uses another style.
- Money with its currency, in the template's own style.
- No duplicate words. If the template says "a period of {{custom.term}} months", the value is "12", not "12 months".

## 3. Create it

Call `create_agreement` with:

- `title`: type of agreement and other party, such as "Mutual NDA - Acme Ltd".
- `templateKey`, and `fields` with every custom name.
- `counterparty.people`: signatories as `signatory`. People who only read or comment as `reviewer`.

You are added as your own company's signatory. Nothing is sent.

## 4. Check the result

Read the draft with `get_agreement` as the other party's lawyer would. If `nextContentOffset` is present, keep reading until the end. Check that:

- both names, the addresses and the dates are right wherever they appear;
- sentences still read correctly around each value you filled in;
- the terms agree with each position from `get_positions` that applies to this type of contract;
- no line of underscores or leftover `{{...}}` remains by accident. `{{signature_blocks}}` belongs there. An address placeholder for the other party stays until they confirm their details.

To fix a value:

- **`format` is `word`**: use `set_agreement_fields`.
- **`format` is `text`**: details are filled in once, when the draft is made. The person can edit the draft in the web app, or you create a corrected one. If you do, tell them the old draft is still there, because you cannot delete it.

If the draft goes against one of the company's positions, or the person asked for terms the template does not have, do not hide that. Name the clause, what the position says and what the draft says. If the template itself is the cause, offer to correct it (skill `write-template`). In a text draft the person can add them in the web app, or you can propose them as redlines once the agreement is under review and back on your side.

## 5. Hand over

Open `review_agreement` and tell the person, in a few lines:

- what was created, from which template and version;
- the values you used that they did not state themselves;
- anything left blank or worth a lawyer's look;
- any clause that differs from the company's positions. If the person asked for a value that does, use it and say so;
- the next step: in **People & signing**, press **Open for their review**, then **Invite** beside each person at the other company. Only they can press these.
