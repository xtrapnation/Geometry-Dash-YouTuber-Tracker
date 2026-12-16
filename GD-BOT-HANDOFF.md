# GD tracker milestone bot

Tells you when a tracked creator reaches a subscriber milestone, with a ready-made card and caption, so you can post it yourself. Free, runs on its own with the nightly stats update, posts nothing anywhere.

## How it works

- After the nightly update succeeds, the bot compares each channel's fresh YouTube subscriber count with the last one it saw (`bot/milestones-state.json`, committed with the backup; don't delete it). Channels new to the tracker start from their current count, so there's no backlog.
- Milestones: 50K, 75K, every 100K up to 1M, every 250K up to 5M, every 500K up to 10M, then every 1M. Creators under 50K are never announced. YouTube rounds public counts, so a card means "YouTube now shows this many", not the exact moment it was crossed.
- The thresholds live in one file, `js/milestones.js`, shared by the bot (`scripts/milestones/core.mjs` loads it) and the website's Milestones tab. Change them there and both follow. The website also shows smaller steps (5K, 10K, 20K–40K) that the bot never announces.
- For each new milestone (up to 10 a night) it opens a GitHub issue labelled **milestone**. The issue @mentions you, so you're notified by email and in the GitHub app. It shows the card image, a caption to copy, and a download link.
- A pinned issue, **📈 Upcoming milestones**, is rewritten every night with everyone expected to reach a milestone in the next 7 days (based on their average daily growth over up to 30 days), with cards and captions ready. You're pinged in a comment the first time someone comes within 3 days, once per creator and milestone.
- Card images are stored as files on the **Milestone cards** release (kept out of the repo's history).
- Every issue carries a hidden `gd-milestone:<channel>:<milestone>` marker, so a milestone is never announced twice, even if a run stops part-way.

## What to do with a notification

1. Open the issue, save the image (or use the download link) and copy the caption.
2. Post it wherever you like.
3. Close the issue.

## Files

- `scripts/milestones/run.mjs`: `detect` (queue new milestones), `notify` (open issues), `preview <folder>` (render cards locally)
- `scripts/milestones/core.mjs`: milestone and queue logic; `card.mjs`: the card image
- Tests: `npm ci --prefix scripts/milestones && npm --prefix scripts/milestones test`
