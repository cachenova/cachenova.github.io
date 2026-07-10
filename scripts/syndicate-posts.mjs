#!/usr/bin/env node
/**
 * Cross-posts newly published blog posts to platforms like dev.to and
 * Hashnode, always pointing their canonical URL back at cachenova.github.io.
 *
 * Invocation:
 *   - Push to main touching src/data/blog: only files GitHub reports as
 *     "added" in the push payload are syndicated (edits to existing posts
 *     are not re-syndicated, to avoid duplicate posts on the target sites).
 *   - workflow_dispatch (manual run): syndicates every published, non-draft
 *     post that isn't already recorded for every platform in the state file
 *     below (so enabling a platform's secrets later backfills just that
 *     platform, without re-publishing to ones already done).
 *
 * State file (.github/syndication-state.json) records which post already
 * has a dev.to / Hashnode article and its id/url, so re-running the
 * workflow never creates duplicates.
 */
import { readFile, writeFile, readdir } from "node:fs/promises";
import path from "node:path";
import matter from "gray-matter";
import slugifyPkg from "slugify";
import kebabcase from "lodash.kebabcase";

const SITE_URL = "https://cachenova.github.io/";
const BLOG_PATH = "src/data/blog";
const STATE_PATH = ".github/syndication-state.json";

const DRY_RUN = process.env.SYNDICATE_DRY_RUN === "true";

const DEVTO_API_KEY = process.env.DEVTO_API_KEY;
const HASHNODE_TOKEN = process.env.HASHNODE_TOKEN;
const HASHNODE_PUBLICATION_ID = process.env.HASHNODE_PUBLICATION_ID;

const hasNonLatin = str => /[^\x00-\x7F]/.test(str);
const slugifyStr = str =>
  hasNonLatin(str) ? kebabcase(str) : slugifyPkg(str, { lower: true });

function log(...args) {
  console.log(...args);
}

function warn(...args) {
  console.warn(...args);
}

async function loadState() {
  try {
    const raw = await readFile(STATE_PATH, "utf8");
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function saveState(state) {
  await writeFile(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`);
}

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walk(full)));
    } else if (/\.(md|mdx)$/.test(entry.name) && !entry.name.startsWith("_")) {
      files.push(full);
    }
  }
  return files;
}

/** Post id (state-file key), e.g. "lit-lab/compressing-reality-a-pca-deep-dive". */
function toId(filePath) {
  return path
    .relative(BLOG_PATH, filePath)
    .split(path.sep)
    .join("/")
    .replace(/\.(md|mdx)$/, "");
}

/** A post is done once every platform we know how to publish to has run. */
function isFullySyndicated(entry) {
  return Boolean(entry?.devto && entry?.hashnode);
}

/** Mirrors src/utils/getPath.ts so the canonical URL matches the live site. */
function computePostMeta(filePath, id) {
  const relDir = path
    .relative(BLOG_PATH, path.dirname(filePath))
    .split(path.sep)
    .filter(segment => segment !== "" && !segment.startsWith("_"))
    .map(slugifyStr);

  const slug = id.split("/").at(-1);
  const urlPath = [...relDir, slug].join("/");

  return {
    slug,
    canonicalUrl: new URL(`posts/${urlPath}/`, SITE_URL).toString(),
  };
}

async function getCandidateFiles() {
  const argFiles = process.argv.slice(2);
  if (argFiles.length > 0) return argFiles;

  const eventName = process.env.GITHUB_EVENT_NAME;

  if (eventName === "push" && process.env.GITHUB_EVENT_PATH) {
    const payload = JSON.parse(
      await readFile(process.env.GITHUB_EVENT_PATH, "utf8")
    );
    const added = new Set();
    for (const commit of payload.commits ?? []) {
      for (const file of commit.added ?? []) added.add(file);
    }
    const candidates = [...added].filter(
      file => file.startsWith(`${BLOG_PATH}/`) && /\.(md|mdx)$/.test(file)
    );
    if (candidates.length > 0) return candidates;
    log("No newly added post files in this push; nothing to syndicate.");
    return [];
  }

  // Manual / workflow_dispatch run: catch up on anything not fully synced yet
  // (e.g. a post whose dev.to publish succeeded but Hashnode's secrets were
  // added later still needs to be reconsidered here).
  const state = await loadState();
  const all = await walk(BLOG_PATH);
  return all.filter(file => !isFullySyndicated(state[toId(file)]));
}

/** Strips MDX-only syntax that syndication targets can't render. */
function toPortableMarkdown(content, canonicalUrl) {
  let body = content;

  // Drop top-level ESM import/export lines (Astro component imports).
  body = body.replace(/^\s*(import|export)\s+.+\s+from\s+["'][^"']+["'];?\s*$/gm, "");

  // Replace custom Astro/JSX components (e.g. <CudaThreadMappingChart ... />)
  // with a pointer back to the original post, since the interactive
  // component can't render on the syndicated platform.
  body = body.replace(
    /<([A-Z][A-Za-z0-9]*)\b[^>]*\/>/g,
    () => `\n> 📊 This section includes an interactive component — [view it on the original post](${canonicalUrl}).\n`
  );
  body = body.replace(
    /<([A-Z][A-Za-z0-9]*)\b[^>]*>[\s\S]*?<\/\1>/g,
    () => `\n> 📊 This section includes an interactive component — [view it on the original post](${canonicalUrl}).\n`
  );

  // Rewrite root-relative asset paths (e.g. src="/images/foo.png") to
  // absolute URLs so images resolve off-site.
  body = body.replace(/(src=["'])\/(?!\/)/g, `$1${SITE_URL}`);
  body = body.replace(/(!\[[^\]]*\]\()\/(?!\/)/g, `$1${SITE_URL}`);

  return body.trim();
}

function sanitizeDevtoTags(tags) {
  return tags
    .map(tag => tag.toLowerCase().replace(/[^a-z0-9]/g, ""))
    .filter(Boolean)
    .slice(0, 4);
}

async function publishToDevto(post) {
  if (!DEVTO_API_KEY) {
    warn(`  [dev.to] Skipped (DEVTO_API_KEY not set) — ${post.title}`);
    return null;
  }

  const body = {
    article: {
      title: post.title,
      body_markdown: post.markdown,
      published: true,
      description: post.description,
      tags: sanitizeDevtoTags(post.tags),
      canonical_url: post.canonicalUrl,
    },
  };

  if (DRY_RUN) {
    log(`  [dev.to] Dry run — would publish "${post.title}"`);
    return { id: "dry-run", url: post.canonicalUrl };
  }

  const res = await fetch("https://dev.to/api/articles", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "api-key": DEVTO_API_KEY,
    },
    body: JSON.stringify(body),
  });

  const json = await res.json();
  if (!res.ok) {
    throw new Error(`dev.to API error (${res.status}): ${JSON.stringify(json)}`);
  }

  log(`  [dev.to] Published: ${json.url}`);
  return { id: json.id, url: json.url };
}

async function hashnodeGraphQL(query, variables) {
  const res = await fetch("https://gql.hashnode.com", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: HASHNODE_TOKEN,
    },
    body: JSON.stringify({ query, variables }),
  });

  const json = await res.json();
  if (!res.ok || json.errors) {
    throw new Error(`Hashnode API error: ${JSON.stringify(json.errors ?? json)}`);
  }
  return json.data;
}

const PUBLISH_POST_MUTATION = /* GraphQL */ `
  mutation PublishPost($input: PublishPostInput!) {
    publishPost(input: $input) {
      post {
        id
        url
      }
    }
  }
`;

async function publishToHashnode(post) {
  if (!HASHNODE_TOKEN || !HASHNODE_PUBLICATION_ID) {
    warn(`  [Hashnode] Skipped (HASHNODE_TOKEN/HASHNODE_PUBLICATION_ID not set) — ${post.title}`);
    return null;
  }

  const baseInput = {
    title: post.title,
    contentMarkdown: post.markdown,
    publicationId: HASHNODE_PUBLICATION_ID,
    originalArticleURL: post.canonicalUrl,
  };

  const tags = post.tags.slice(0, 5).map(tag => ({
    name: tag,
    slug: slugifyStr(tag),
  }));

  if (DRY_RUN) {
    log(`  [Hashnode] Dry run — would publish "${post.title}"`);
    return { id: "dry-run", url: post.canonicalUrl };
  }

  try {
    const data = await hashnodeGraphQL(PUBLISH_POST_MUTATION, {
      input: { ...baseInput, tags },
    });
    log(`  [Hashnode] Published: ${data.publishPost.post.url}`);
    return data.publishPost.post;
  } catch (err) {
    // Some publications reject ad-hoc tag creation; retry without tags
    // rather than failing the whole run over a cosmetic field.
    warn(`  [Hashnode] Publish with tags failed, retrying without tags: ${err.message}`);
    const data = await hashnodeGraphQL(PUBLISH_POST_MUTATION, {
      input: baseInput,
    });
    log(`  [Hashnode] Published: ${data.publishPost.post.url}`);
    return data.publishPost.post;
  }
}

async function main() {
  const files = await getCandidateFiles();
  if (files.length === 0) {
    log("Nothing to syndicate.");
    return;
  }

  const state = await loadState();
  const now = new Date();
  let stateChanged = false;

  for (const file of files) {
    const raw = await readFile(file, "utf8");
    const { data: frontmatter, content } = matter(raw);
    const id = toId(file);

    if (frontmatter.draft) {
      log(`Skipping draft: ${id}`);
      continue;
    }
    if (frontmatter.pubDatetime && new Date(frontmatter.pubDatetime) > now) {
      log(`Skipping scheduled (future) post: ${id}`);
      continue;
    }
    if (isFullySyndicated(state[id]) && !DRY_RUN) {
      log(`Already fully syndicated, skipping: ${id}`);
      continue;
    }

    const { canonicalUrl } = computePostMeta(file, id);
    const post = {
      title: frontmatter.title,
      description: frontmatter.description ?? "",
      tags: frontmatter.tags ?? [],
      canonicalUrl,
      markdown: toPortableMarkdown(content, canonicalUrl),
    };

    log(`\nSyndicating: ${post.title} (${canonicalUrl})`);

    // Merge into (rather than replace) any existing entry, so a backfill run
    // that only publishes a newly-enabled platform doesn't drop the record
    // of a platform that was already published.
    const existing = state[id] ?? {};
    const results = { ...existing, title: post.title, canonicalUrl, syndicatedAt: now.toISOString() };
    let anyPublished = false;

    if (existing.devto) {
      log(`  [dev.to] Already syndicated, skipping.`);
    } else {
      try {
        const devto = await publishToDevto(post);
        if (devto) {
          results.devto = devto;
          anyPublished = true;
        }
      } catch (err) {
        warn(`  [dev.to] Failed: ${err.message}`);
      }
    }

    if (existing.hashnode) {
      log(`  [Hashnode] Already syndicated, skipping.`);
    } else {
      try {
        const hashnode = await publishToHashnode(post);
        if (hashnode) {
          results.hashnode = hashnode;
          anyPublished = true;
        }
      } catch (err) {
        warn(`  [Hashnode] Failed: ${err.message}`);
      }
    }

    if (anyPublished && !DRY_RUN) {
      state[id] = results;
      stateChanged = true;
    }
  }

  if (stateChanged && !DRY_RUN) {
    await saveState(state);
    log(`\nUpdated ${STATE_PATH}`);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
