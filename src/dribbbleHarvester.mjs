import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright-core';
import { findChromeExecutable } from './findChrome.mjs';

const DRIBBBLE_BASE_URL = 'https://dribbble.com';
const DEFAULT_TIMEOUT_MS = 30_000;
const PAGE_SETTLE_MS = 1_500;
const ITEM_DELAY_MS = 500;
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const slugify = (value) =>
  value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'untitled';

const extractShotId = (url) => {
  const match = url.match(/\/shots\/(\d+)/);
  return match?.[1] ?? null;
};

const ensureDirectory = async (directoryPath) => {
  await fs.mkdir(directoryPath, { recursive: true });
};

const fileExtensionFor = ({ contentType, url }) => {
  if (contentType?.includes('png')) {
    return 'png';
  }

  if (contentType?.includes('jpeg') || contentType?.includes('jpg')) {
    return 'jpg';
  }

  if (contentType?.includes('webp')) {
    return 'webp';
  }

  if (contentType?.includes('gif')) {
    return 'gif';
  }

  if (contentType?.includes('mp4')) {
    return 'mp4';
  }

  if (contentType?.includes('webm')) {
    return 'webm';
  }

  const pathname = new URL(url).pathname;
  const extension = path.extname(pathname).replace('.', '');
  return extension || 'bin';
};

const downloadAsset = async ({ url, destinationPath }) => {
  const response = await fetch(url, {
    headers: {
      Referer: DRIBBBLE_BASE_URL,
      'User-Agent': USER_AGENT
    }
  });

  if (!response.ok) {
    throw new Error(`Failed to download asset: ${response.status} ${response.statusText}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  await fs.writeFile(destinationPath, Buffer.from(arrayBuffer));
  return response.headers.get('content-type');
};

const collectSearchResults = async ({ page, query, limit, scrollSteps }) => {
  const searchUrl = `${DRIBBBLE_BASE_URL}/search/${encodeURIComponent(query)}`;

  await page.goto(searchUrl, {
    waitUntil: 'domcontentloaded',
    timeout: DEFAULT_TIMEOUT_MS
  });

  await delay(PAGE_SETTLE_MS);

  const seenShotIds = new Set();
  const items = [];

  for (let step = 0; step < scrollSteps && items.length < limit; step += 1) {
    const batch = await page.evaluate((baseUrl) => {
      const anchors = Array.from(document.querySelectorAll('a[href*="/shots/"]'));

      return anchors
        .map((anchor) => {
          const href = anchor.getAttribute('href');

          if (!href) {
            return null;
          }

          const url = new URL(href, baseUrl).toString();
          const text = anchor.textContent?.trim() ?? '';
          const image =
            anchor.querySelector('img') ??
            anchor.closest('li, article, div')?.querySelector('img');
          const title = image?.getAttribute('alt')?.trim() || text.replace(/^view\s+/i, '') || null;

          return {
            url,
            title,
            previewImageUrl:
              image?.getAttribute('src') ||
              image?.getAttribute('data-src') ||
              image?.getAttribute('srcset')?.split(',')[0]?.trim().split(' ')[0] ||
              null
          };
        })
        .filter((entry) => entry?.url.includes('/shots/'));
    }, DRIBBBLE_BASE_URL);

    for (const item of batch) {
      const shotId = extractShotId(item.url);

      if (!shotId || seenShotIds.has(shotId)) {
        continue;
      }

      seenShotIds.add(shotId);
      items.push({
        shotId,
        shotUrl: item.url,
        title: item.title,
        previewImageUrl: item.previewImageUrl
      });

      if (items.length >= limit) {
        break;
      }
    }

    await page.mouse.wheel(0, 2400);
    await delay(750);
  }

  return items.slice(0, limit);
};

const collectShotDetail = async ({ browserContext, item }) => {
  const detailPage = await browserContext.newPage();

  try {
    await detailPage.goto(item.shotUrl, {
      waitUntil: 'domcontentloaded',
      timeout: DEFAULT_TIMEOUT_MS
    });
    await delay(PAGE_SETTLE_MS);

    const detail = await detailPage.evaluate(() => {
      const pageTitle = document
        .querySelector('meta[property="og:title"]')
        ?.getAttribute('content')
        ?.trim();
      const assetUrl =
        document.querySelector('meta[property="og:image"]')?.getAttribute('content')?.trim() ||
        document.querySelector('meta[name="twitter:image"]')?.getAttribute('content')?.trim() ||
        null;

      return {
        pageTitle,
        assetUrl
      };
    });

    return {
      ...item,
      title: detail.pageTitle || item.title || `shot-${item.shotId}`,
      assetUrl: detail.assetUrl || item.previewImageUrl || null
    };
  } finally {
    await detailPage.close();
  }
};

export const harvestDribbble = async ({
  query,
  limit,
  outputDirectory,
  scrollSteps,
  headful
}) => {
  const executablePath = findChromeExecutable();
  const browser = await chromium.launch({
    executablePath,
    channel: undefined,
    headless: !headful,
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-first-run',
      '--no-default-browser-check'
    ]
  });

  try {
    const context = await browser.newContext({
      userAgent: USER_AGENT,
      locale: 'en-US',
      viewport: { width: 1440, height: 1200 }
    });
    const page = await context.newPage();

    const results = await collectSearchResults({
      page,
      query,
      limit,
      scrollSteps
    });

    if (results.length === 0) {
      throw new Error('No shots found. Dribbble may have blocked the session or changed the markup.');
    }

    const queryDirectory = path.resolve(process.cwd(), outputDirectory, slugify(query));
    const assetsDirectory = path.join(queryDirectory, 'assets');
    await ensureDirectory(assetsDirectory);

    const manifest = [];

    for (const [index, item] of results.entries()) {
      const detail = await collectShotDetail({
        browserContext: context,
        item
      });

      if (!detail.assetUrl) {
        manifest.push({
          shotId: detail.shotId,
          shotUrl: detail.shotUrl,
          title: detail.title,
          status: 'skipped'
        });
        continue;
      }

      const extension = fileExtensionFor({ url: detail.assetUrl });
      const baseName = `${String(index + 1).padStart(3, '0')}-${slugify(detail.title)}`;
      const destinationPath = path.join(assetsDirectory, `${baseName}.${extension}`);

      try {
        const contentType = await downloadAsset({
          url: detail.assetUrl,
          destinationPath
        });
        const finalExtension = fileExtensionFor({
          contentType,
          url: detail.assetUrl
        });
        const finalPath =
          finalExtension === extension
            ? destinationPath
            : path.join(assetsDirectory, `${baseName}.${finalExtension}`);

        if (finalPath !== destinationPath) {
          await fs.rename(destinationPath, finalPath);
        }

        manifest.push({
          shotId: detail.shotId,
          shotUrl: detail.shotUrl,
          title: detail.title,
          assetUrl: detail.assetUrl,
          status: 'downloaded',
          localPath: path.relative(queryDirectory, finalPath),
          contentType
        });
      } catch (error) {
        manifest.push({
          shotId: detail.shotId,
          shotUrl: detail.shotUrl,
          title: detail.title,
          assetUrl: detail.assetUrl,
          status: 'failed',
          error: error instanceof Error ? error.message : String(error)
        });
      }

      await delay(ITEM_DELAY_MS);
    }

    const summary = {
      query,
      capturedAt: new Date().toISOString(),
      source: `${DRIBBBLE_BASE_URL}/search/${encodeURIComponent(query)}`,
      limit,
      results: manifest
    };

    await fs.writeFile(
      path.join(queryDirectory, 'manifest.json'),
      `${JSON.stringify(summary, null, 2)}\n`,
      'utf8'
    );

    return {
      outputDirectory: queryDirectory,
      totalResults: manifest.length,
      downloadedAssets: manifest.filter((item) => item.status === 'downloaded').length,
      skippedAssets: manifest.filter((item) => item.status !== 'downloaded').length
    };
  } finally {
    await browser.close();
  }
};
