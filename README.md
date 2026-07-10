# Cache Nova

# Description

My personal blog focused on CS (especially AI), maths and research paper reproduction.

### Stack Used

I've built this blog using [Astro](https://astro.build/ "https://astro.build/"), and deployed it using Github Pages.

### Post Syndication

New posts merged into `main` are automatically cross-posted to [dev.to](https://dev.to) and [Hashnode](https://hashnode.com) via `.github/workflows/syndicate-posts.yml`, with `canonical_url` / `originalArticleURL` pointed back at this site to keep SEO credit here. To enable it, add these repo secrets (Settings → Secrets and variables → Actions):

- `DEVTO_API_KEY` — from [dev.to/settings/extensions](https://dev.to/settings/extensions)
- `HASHNODE_TOKEN` — a personal access token from [hashnode.com/settings/developer](https://hashnode.com/settings/developer)
- `HASHNODE_PUBLICATION_ID` — the publication ID to publish under (visible in your Hashnode publication's dashboard URL/settings)

A platform is skipped (not failed) if its secrets aren't set, so you can enable them one at a time. The workflow only syndicates newly **added** post files on push, and tracks what's already been posted in `.github/syndication-state.json` so re-runs never duplicate a post. Run the workflow manually from the Actions tab (with the "dry run" input) to preview or to backfill older posts.

### Copyright

All content published on this blog is my intellectual property and may not be used, reproduced, or redistributed without permission.
