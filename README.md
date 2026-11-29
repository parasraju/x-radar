# x-radar

Static dashboard for [@paras_raju_](https://x.com/paras_raju_) on X.

The page is HTML, CSS, and vanilla JavaScript. It fetches [`data/data.json`](data/data.json) with a `?t=` cache-buster, then fetches it again every 5 minutes while the tab is open, without reloading the page. It does not call the X API and it has no server. The header shows the snapshot clock in IST and a “Last updated … ago” label taken from `generated_at`.

Keep the file at `data/data.json` with the same schema. A job can commit a new snapshot to `main` on its own; this page picks it up on the next refresh.

Live: https://parasraju.github.io/x-radar/

## On the page

- Profile stats and the snapshot time in IST
- Posts in the seven days before the snapshot, replies sent, likes received, impressions, and comments still waiting for a reply
- Daily activity chart (posts and likes, or impressions)
- Comments where `replied_by_me` is false
- Top posts by impressions and by likes
- Searchable, sortable feed with tabs for posts, replies, comments, and mentions

Counts are computed from the file. Days on the chart use Asia/Kolkata. Empty days are gaps in the snapshot, not filled-in posts.

## Deploy

Every push to `main` runs [`.github/workflows/pages.yml`](.github/workflows/pages.yml), including commits that only change `data/data.json`. The workflow has no path filter. The pushing credential has to be one that is allowed to start GitHub Actions (a personal access token or a GitHub App). The default `GITHUB_TOKEN` from another workflow does not start this one.
