---
name: contract-portfolio
description: Answer questions across all of the company's contracts in OpenCLM. Use when the person asks what needs their attention, what is stuck, what expires or renews soon, what was agreed with a company, or wants a status report or a search over contracts.
---

# See across all contracts

Contracts live in **two** places. A question about "our contracts" needs both:

- `list_agreements`: made in OpenCLM.
- `list_external_contracts`: signed elsewhere and recorded.

If the person belongs to several companies (`whoami`), say which one you looked at, or cover each and keep them apart.

## What needs attention

Start with `my_work` and `list_notifications`. Then sort by what the person can do:

1. **Waiting on them**: agreements to review (`reviewAssignedTo` is `sender`) or to sign.
2. **Waiting on the other side**: with how long since `updatedAt`. Suggest a nudge if it is more than a week, and check `list_invitations`, because an invitation nobody opened is a common cause.
3. **Forgotten**: old drafts nobody sent.

Lead with the one to three things to do now. Do not mark notifications as read unless the person asks.

## What ends or renews

1. `list_external_contracts` with `endingBy` returns recorded contracts that end or renew by a date, including those already past.
2. `list_agreements` does not show dates. For executed agreements, `keyDates` is in `get_agreement`. Read each one that matters.
3. Contracts **without** dates will not show up in any date search. Say how many there are, and offer to read them and add dates (`set_agreement_dates`, `update_external_contract`).
4. Sort by the date a decision is needed, not by the end date. With 60 days' notice, a December 31 renewal is an end of October decision.

OpenCLM emails a reminder before each date to the company's administrators and contract managers, by default 60, 30 and 7 days ahead. An administrator can change or turn this off under Settings, Reminders. The reminder is about the date itself: if notice is due earlier than that, say so, and offer to put the notice deadline in their calendar if you can.

## What did we agree with a company

Search both lists by legal name and by a shorter form of it. Read the actual text before you answer. Quote the clause, name the contract and its date, and link it. If a later contract or amendment changes the answer, say so. If it is not in the text, say "the contract does not say", never what such contracts usually say.

You cannot read the text of a recorded contract unless it has a PDF (`download_external_contract`).

## Reports

Count from the full lists, not from memory. Give totals by status, then exceptions. Say what is not covered, such as records without dates. Offer `show_agreements` when the person wants to click through them.
