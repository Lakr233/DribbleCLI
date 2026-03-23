import fs from 'node:fs';

const chromeCandidates = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser'
].filter(Boolean);

export const findChromeExecutable = () => {
  const executablePath = chromeCandidates.find((candidate) => fs.existsSync(candidate));

  if (!executablePath) {
    throw new Error(
      'Chrome executable not found. Set CHROME_PATH or install Google Chrome/Chromium.'
    );
  }

  return executablePath;
};
