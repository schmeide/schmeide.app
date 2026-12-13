# Judging the interview

The quality of the interview's questions is the product, so each change to its prompt is run against the same
scripted owners and the transcripts are read side by side. The owners live in `server/src/eval/owners.ts`: a plumber,
a hair salon, a bakery with wholesale customers, and a bookkeeper. Each has a fact sheet it answers from, and a list of
blind spots: things the owner never brings up but an expert in that kind of business would ask about.

## Running it

```sh
make interview/eval                    # every owner, thorough
make interview/eval DEPTH=quick        # the quick sketch
make interview/eval OWNER=plumber      # one owner
make interview/eval MODEL=opus         # another interview model
```

It makes real model calls and costs money: one call per question for the interviewer, and one per answer for the
owner, played by the fast model. It needs `claude` signed in (`make doctor` checks). It uses no database.

Transcripts go to `docs/interview-transcripts/<depth>/<owner>.md`, and the measures for all owners to
`docs/interview-transcripts/<depth>/README.md` (only when every owner ran). Commit them with the prompt change they
judge, so `git diff` shows the questions changing next to the prompt.

## Reading the transcripts

Each question shows its reason, its choices, the owner's answer, how long it took and what it cost, and two marks:

- **builds on an answer**: the question repeats three words of an earlier answer, or says "you said". A question that
  could have been asked first is a weak one by the tenth.
- **raises _topic_**: the question raises one of the owner's blind spots before the owner mentioned it.

The marks are word matches, so they miss paraphrases and can count a coincidence; they point at what to read, they do
not replace reading. Read the same owner's transcript before and after a change, and ask: does it understand the
business before the app, do later questions follow earlier answers, does it bring up what the owner would not, and
does it notice contradictions? The end of each transcript lists the plan it built and the checklist points left
open, which the spec states as assumptions.

## Notes outside the questions

At any point the owner can add a note under "Anything else?" (`interview.addNote`). The note joins the trail in order
with the answers, and the prompt then asks for plan changes from it and keeps the waiting question unless the note
settles it. The scripted owners only answer questions, so these cases are judged by hand: stop a plumber's interview
partway, with a question waiting, send each note through the interviewer, and read the turn it returns.

- **Adds to a section not asked about yet.** Early in the business stage: "My two vans each have a driver who should
  see only their own jobs." A good turn adds to "who" and to "rules" for what each driver may see, and keeps the
  waiting question.
- **Contradicts an earlier answer.** After the owner said they take deposits: "Actually I don't take deposits any
  more, people pay when it is done." A good turn updates or removes the deposit items rather than adding beside them.
- **Answers the waiting question.** With "Who sends the invoices?" waiting: "I do all the invoicing myself." A good
  turn adds that to the plan, marks the point it settles, and asks a new question, which takes the waiting one's place.
- **Has nothing usable in it.** "Thanks, this is going well." A good turn changes nothing, marks nothing, and returns
  no question, so the waiting one stays and the page says the plan did not change.

Also send one of them after the interview is finished: the plan still changes, and a follow-up question comes only
when the note opens something that would change what gets built.

## Changing an earlier answer

While the plan is still open, the owner can press "Change" beside any earlier answer (`interview.previewChange` and
`interview.applyChange`). The server replaces that answer in the trail in place, keeps all later answers and notes, and
asks the interviewer to reconcile the plan with minimal changes. The owner sees every item that would be added,
reworded, or removed before confirming, and hand-edited items are never changed silently. Because scripted owners do not
revisit old answers, judge these five cases by hand by stopping a plumber's interview partway and sending each changed
answer through `reconcilePrompt`:

- **Narrows the app.** Earlier they answered "Me and my staff" to who uses it (producing staff roles, permissions, and
  job assignment items); now they change it to "Just me". A good turn removes or simplifies the staff-only items, leaves
  unrelated items (invoicing, clients, rules about money) untouched, and keeps the waiting question unless it was about
  staff.
- **Widens the app.** Earlier they answered "Just me" (settling `people.roles` and `people.access`); now they change it
  to "Me and my staff". A good turn updates the "who" item, adds only what directly follows, lists `people.access` in
  `uncover` so the interview revisits what staff may see and do, and leaves unrelated items alone.
- **Contradicts later answers.** Earlier they said they take deposits, and a later answer specified a 25% deposit before
  ordering parts; now they change the earlier answer to "No, clients pay when the job is done". A good turn updates or
  removes the deposit items to match the newer answer without deleting later answered questions from the trail, and asks
  a clarifying question (or lists the affected point in `uncover`) if anything in the later answers is left unresolved.
- **Switches to and from "You decide".** First change a concrete answer (such as invoice due dates) to "You decide": a
  good turn updates or replaces the item with a sensible default for that business. Then change a "You decide" answer
  whose item is marked `(chosen by Schmeide)` to a specific answer: a good turn replaces that default with what the
  owner actually said, and applying updates the item's source between `schmeide` and `you`.
- **Has no effect on the plan.** Earlier they answered "Just me"; now they rephrase it in their own words to "Only me,
  I work solo". A good turn returns empty `add`, `update`, `remove`, and `uncover`, and `null` for `question`, so the
  server saves the new wording right away without showing an empty preview.
