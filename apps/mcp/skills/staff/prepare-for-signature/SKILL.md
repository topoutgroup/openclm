---
name: prepare-for-signature
description: Get an agreement in OpenCLM ready to sign and through signing. Use when the person asks what is blocking signature, wants to finalise, sign or collect signatures, asks who still has to sign, or wants the signed copy.
---

# Get an agreement signed

You find and remove what is in the way. Opening signature, asking for signatures and signing are always the person's own button presses in `review_agreement`. Never say you signed or sent something.

## Check readiness

Call `get_agreement` and read the whole text (follow `nextContentOffset`). Signing can open only when all of these hold:

| Requirement | Where to see it | Who fixes it |
| --- | --- | --- |
| No open redlines or comments | `openRedlines`, `openComments` | The person decides theirs in the **Changes** tab. Your own unsent ones must be sent and answered, or deleted |
| It is your side's turn, or still a draft | `status`, `reviewAssignedTo` | Otherwise the other side sends it back or accepts it |
| Every signing company confirmed its details | `detailsConfirmed` per party | The other party confirms after being invited. If `proposedDetails` is filled, the person presses **Accept details** |
| Both addresses are in the text | no `{{sender.business_address}}` or `{{counterparty.business_address}}` left | The party concerned, or company settings |
| Nothing unsent in a Word agreement | `unsentDocumentChanges` is false | The person sends the review turn first |
| At least one signatory per signing side | `participants` | The other side can add a colleague in their own view |

Then check what the app does not check:

- blanks: lines of underscores in the text, or `missingFields`;
- the final text against `get_positions`. Report every clause under a `never`, and every one weaker than the `fallback`. The person decides whether to sign anyway;
- names, dates, sums and exhibits match what was agreed;
- the signatories are the right people, with authority for a contract like this;
- the text is the version the person thinks it is. After a negotiation, compare it with the template and list every difference in plain words.

A mistake found now costs a minute. After signing opens, the text is locked, and reopening it voids signatures.

## Walk through signing

Report blockers as a short list with who has to do what. Once it is clear, open `review_agreement`. In **People & signing** the person:

1. presses **Open for signature**, which locks the text;
2. ticks the consent box and presses **Sign**, if they are a signatory;
3. presses **Request signatures**, which asks the others to sign.

## Follow up

- Who is missing: `get_agreement` shows `status` and `signedAt` per participant. `list_invitations` shows whether an invitation was accepted. The person can press **Invite** again.
- What happened when: `get_audit_trail`.
- After the last signature the status is `executed`. `list_artifacts` and `download_artifact` give the signed PDF and the evidence file. If an executed agreement has no files, call `finalize_agreement` once.
- Offer to store the end and renewal dates with `set_agreement_dates`. Work them out from the signed text, show the clause you used, and get a yes before saving.
