#!/usr/bin/env node
import process from 'node:process';
import { parseArgs } from 'node:util';
import { harvestDribbble } from './dribbbleHarvester.mjs';

const printUsage = () => {
  console.log(`dribble <query> [options]

Options:
  --limit <number>         Max number of shots to collect. Default: 12
  --output <directory>     Output directory. Default: ./output
  --scroll-steps <number>  How many scroll rounds to use on the search page. Default: 8
  --headful                Launch Chrome with UI for debugging
  --help                   Show this help
`);
};

const main = async () => {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      limit: {
        type: 'string',
        default: '12'
      },
      output: {
        type: 'string',
        default: 'output'
      },
      'scroll-steps': {
        type: 'string',
        default: '8'
      },
      headful: {
        type: 'boolean',
        default: false
      },
      help: {
        type: 'boolean',
        default: false
      }
    }
  });

  if (values.help || positionals.length === 0) {
    printUsage();
    process.exit(values.help ? 0 : 1);
  }

  const query = positionals.join(' ').trim();
  const limit = Number.parseInt(values.limit, 10);
  const scrollSteps = Number.parseInt(values['scroll-steps'], 10);

  if (!Number.isFinite(limit) || limit <= 0) {
    throw new Error('--limit must be a positive integer.');
  }

  if (!Number.isFinite(scrollSteps) || scrollSteps <= 0) {
    throw new Error('--scroll-steps must be a positive integer.');
  }

  console.log(`Collecting Dribbble references for "${query}"...`);

  const result = await harvestDribbble({
    query,
    limit,
    outputDirectory: values.output,
    scrollSteps,
    headful: values.headful
  });

  console.log(`Saved ${result.downloadedAssets}/${result.totalResults} assets to ${result.outputDirectory}`);

  if (result.skippedAssets > 0) {
    console.log(`Skipped ${result.skippedAssets} items. See manifest.json for details.`);
  }
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
