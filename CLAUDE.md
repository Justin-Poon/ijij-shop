# IJIJ Shop: notes for Claude

Shop + bio site for itsjustinjapan (see README.md).

**Any customer-facing words** (shop and waitlist pages, emails, listing-images/, launch-content/) follow the voice guide in
the studio repo: `Justin-Poon/ijij-studio` → **VOICE.md** (warm, first person, like telling a friend; run its checklist).

**Guide layouts:** if Justin is stuck on how a guide page or section should look, suggest browsing best-selling travel guides
and planners on Etsy for layout inspiration (search e.g. "Japan travel guide PDF", "travel planner template"; sort by reviews).
Borrow the structure and ideas, never copy their design or wording.

## Tasks live in Life OS (Justin, 6 Dec)
**Life OS is the one task list** for everything (ijij, the guide, the shop, the studio). Repo files hold notes and how-tos only:
no checkbox to-do lists. When Justin asks for something to be added "to the backlog", or a to-do comes up that won't be done
this session, add it to Life OS. When one is done, tick it off there.
- Data: Life OS KV namespace `f4f16e0bd0ed444997e1e4d4fed8d867` (account `4af9b9c5ef8e99d7d7899b83697f08bf`), key `data:tasks`
  (a JSON array), via `https://api.cloudflare.com/client/v4/accounts/<account>/storage/kv/namespaces/<ns>/values/data:tasks`
  with `Authorization: Bearer proxy-injected`. Read it fresh right before writing (Justin edits it on his phone), change only
  your tasks, write the whole array back. KV reads can lag ~60 s after a write.
- A task: `{id (32 hex), title, status ("Inbox" | "Today" | "This week" | "Later" | "Done"), priority ("High" | "Medium" | "Low"),
  area "💰 Money", category "ijij", due ("YYYY-MM-DD" or null), completed (date or null), projectIds [from key data:projects],
  body (markdown notes), created, updated, loop null}`. Done = `status: "Done"` + `completed` date.
