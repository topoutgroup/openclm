---
name: sign-received-agreement
description: Help the person confirm their company details, accept and sign an agreement they received, pass it to the right signatory, or get the signed copy. Use when they want to sign, ask why they cannot sign yet, or are not the right person to sign.
---

# Sign an agreement you received

Signing is the person's own act. You help them understand and prepare; they press every button in `review_agreement`. Never say you signed, confirmed or accepted anything, and never push them to sign.

## Before they sign

1. Call `get_agreement` and read the whole text (follow `nextContentOffset`).
2. If they have not had it explained yet, offer that first (skill `review-received-agreement`). At least tell them the main duties, the money, the length and how to leave.
3. Check names, dates, sums, blanks and exhibits. If they negotiated, check that each agreed change is really in the final text.
4. Ask whether they may sign for the company if that is not clear. If not, they should name the right person instead.

## The steps in the view

In the **People & signing** tab:

1. **Confirm details**: name, job title, in what capacity they sign, and the company's exact legal name and address. They have to tick that they are authorised. `requiredCompanyFields` lists what the sender insists on. If they change the company details, the sender has to accept them first.
2. **Accept and open for signature**: only when no redlines or comments are open. This locks the text.
3. **Sign**: type the full name, tick the consent box, confirm.

If the sender opened signing, step 2 is already done.

## If something is in the way

- **Open redlines or comments**: decide theirs, and send back or remove your own.
- **It is the sender's turn**: wait for them. Nothing can be changed now.
- **Company details pending**: the sender has to accept them.
- **They found a problem after signing opened**: **Ask for changes** reopens the review. It voids every signature given so far, so say that first.
- **Someone else has to sign**: **Invite to sign** emails a colleague. Check the address with the person first.
- **No buttons in this app**: give them the `webUrl` and let them finish there.

## Afterwards

When the status is `executed`, `list_artifacts` and `download_artifact` give the signed PDF. Suggest they keep it, and name the dates to remember: the end, the renewal and the last day to give notice.
