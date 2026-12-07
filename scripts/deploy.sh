#!/bin/sh
# Builds the site and force-pushes dist/ to the gh-pages branch of `origin`,
# which GitHub Pages serves. The branch holds only the latest build.
set -e
cd "$(dirname "$0")/.."
remote=$(git remote get-url origin)
from=$(git rev-parse --short HEAD)
npm run build
touch dist/.nojekyll
rm -rf dist/.git
git -C dist init -q -b gh-pages
git -C dist add -A
git -C dist commit -q -m "Deploy $from"
git -C dist push -f "$remote" gh-pages
rm -rf dist/.git
