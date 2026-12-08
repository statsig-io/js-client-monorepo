#!/usr/bin/env bash
#
# Prints the SHA-384 Subresource Integrity (SRI) hashes of the browser bundles
# in a published @statsig/js-client version, as a Markdown block for the
# GitHub release notes.
#
# The hashes come from the tarball on npm, never from a local build, because
# a rebuild doesn't guarantee the same bytes. The script checks the tarball
# against the integrity value from the npm registry, and checks that the
# exact-version jsDelivr URL of each bundle serves the same bytes.
#
# Usage: tools/scripts/sri-hashes.sh <version>
# Example: tools/scripts/sri-hashes.sh 3.33.8

set -euo pipefail

readonly PACKAGE='@statsig/js-client'
readonly CDN_BASE_URL='https://cdn.jsdelivr.net/npm'
readonly BUNDLES=(
  'statsig-js-client.min.js'
  'statsig-js-client+session-replay.min.js'
  'statsig-js-client+web-analytics.min.js'
  'statsig-js-client+session-replay+web-analytics.min.js'
)
readonly EXAMPLE_BUNDLE='statsig-js-client+session-replay+web-analytics.min.js'

NPM_TIMEOUT_SEC="${NPM_TIMEOUT_SEC:-600}"
CDN_TIMEOUT_SEC="${CDN_TIMEOUT_SEC:-600}"
RETRY_INTERVAL_SEC="${RETRY_INTERVAL_SEC:-30}"

log() {
  echo "$*" >&2
}

fail() {
  echo "::error::$*" >&2
  exit 1
}

# Reads stdin and prints its base64-encoded digest. $1 is sha384 or sha512.
digest_base64() {
  openssl dgst "-$1" -binary | openssl base64 -A
}

# Runs a command until it succeeds or the timeout passes.
# Usage: retry_until <timeout_sec> <description> <command...>
retry_until() {
  local timeout_sec=$1
  local description=$2
  shift 2

  local deadline=$(($(date +%s) + timeout_sec))
  until "$@"; do
    if [ "$(date +%s)" -ge "$deadline" ]; then
      fail "Timed out after ${timeout_sec}s waiting for ${description}"
    fi
    log "${description} isn't available yet. Retrying in ${RETRY_INTERVAL_SEC}s..."
    sleep "$RETRY_INTERVAL_SEC"
  done
}

npm_version_exists() {
  [ "$(npm view "${PACKAGE}@${VERSION}" version 2>/dev/null)" = "$VERSION" ]
}

fetch() {
  curl --fail --silent --show-error --location --max-time 120 \
    --output "$2" "$1"
}

VERSION="${1:-}"
if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  fail "Usage: $0 <version>, for example 3.33.8. Got: '${VERSION}'"
fi

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

log "Waiting for ${PACKAGE}@${VERSION} on npm..."
retry_until "$NPM_TIMEOUT_SEC" "${PACKAGE}@${VERSION} on npm" npm_version_exists

TARBALL_URL="$(npm view "${PACKAGE}@${VERSION}" dist.tarball)" ||
  fail "Couldn't read the tarball URL of ${PACKAGE}@${VERSION} from npm"
EXPECTED_INTEGRITY="$(npm view "${PACKAGE}@${VERSION}" dist.integrity)" ||
  fail "Couldn't read the integrity of ${PACKAGE}@${VERSION} from npm"
if [[ "$TARBALL_URL" != https://registry.npmjs.org/* ]]; then
  fail "Unexpected tarball URL for ${PACKAGE}@${VERSION}: ${TARBALL_URL}"
fi

log "Downloading ${TARBALL_URL}..."
TARBALL="${WORK_DIR}/package.tgz"
fetch "$TARBALL_URL" "$TARBALL"

ACTUAL_INTEGRITY="sha512-$(digest_base64 sha512 <"$TARBALL")"
if [ "$ACTUAL_INTEGRITY" != "$EXPECTED_INTEGRITY" ]; then
  fail "Tarball integrity mismatch: npm registry has ${EXPECTED_INTEGRITY}, download has ${ACTUAL_INTEGRITY}"
fi

tar -xzf "$TARBALL" -C "$WORK_DIR" package/build ||
  fail "Couldn't extract package/build from ${PACKAGE}@${VERSION}"
BUILD_DIR="${WORK_DIR}/package/build"

# Fail if the package ships a bundle this script doesn't know about, so a new
# bundle can't be released without a published hash.
EXPECTED_FILES="$(printf '%s\n' "${BUNDLES[@]}" | LC_ALL=C sort | paste -sd ' ' -)"
ACTUAL_FILES="$(find "$BUILD_DIR" -maxdepth 1 -type f -name '*.min.js' -exec basename {} \; | LC_ALL=C sort | paste -sd ' ' -)"
if [ "$ACTUAL_FILES" != "$EXPECTED_FILES" ]; then
  fail "Bundles in package/build don't match the expected list. Expected: ${EXPECTED_FILES}. Found: ${ACTUAL_FILES}."
fi

declare -a INTEGRITIES=()
for bundle in "${BUNDLES[@]}"; do
  url="${CDN_BASE_URL}/${PACKAGE}@${VERSION}/build/${bundle}"
  cdn_file="${WORK_DIR}/cdn-${bundle}"

  log "Checking ${url}..."
  retry_until "$CDN_TIMEOUT_SEC" "$url" fetch "$url" "$cdn_file"

  npm_hash="$(digest_base64 sha384 <"${BUILD_DIR}/${bundle}")"
  cdn_hash="$(digest_base64 sha384 <"$cdn_file")"
  if [ "$npm_hash" != "$cdn_hash" ]; then
    fail "jsDelivr serves different bytes for ${url}: npm sha384-${npm_hash}, jsDelivr sha384-${cdn_hash}"
  fi

  INTEGRITIES+=("sha384-${npm_hash}")
done

example_integrity=''
table_rows=''
for i in "${!BUNDLES[@]}"; do
  bundle="${BUNDLES[$i]}"
  url="${CDN_BASE_URL}/${PACKAGE}@${VERSION}/build/${bundle}"
  table_rows+="| [\`${bundle}\`](${url}) | \`${INTEGRITIES[$i]}\` |"$'\n'
  if [ "$bundle" = "$EXAMPLE_BUNDLE" ]; then
    example_integrity="${INTEGRITIES[$i]}"
  fi
done

cat <<EOF
<!-- sri-hashes:start -->
### Browser script SRI (SHA-384)

To pin this exact version and have the browser verify it, add \`integrity\` and \`crossorigin="anonymous"\` to the script tag:

\`\`\`html
<script
  src="${CDN_BASE_URL}/${PACKAGE}@${VERSION}/build/${EXAMPLE_BUNDLE}?apikey=YOUR_CLIENT_API_KEY"
  integrity="${example_integrity}"
  crossorigin="anonymous"
></script>
\`\`\`

| Bundle | \`integrity\` |
| --- | --- |
${table_rows}
These hashes are computed from the npm package, and jsDelivr serves the same bytes. They're valid only for URLs that name this exact version. Don't add \`integrity\` to a floating URL such as \`@3\` or \`@latest\`, because the file behind it changes with each release.
<!-- sri-hashes:end -->
EOF

log "Done: SRI hashes for ${PACKAGE}@${VERSION} verified against npm and jsDelivr."
