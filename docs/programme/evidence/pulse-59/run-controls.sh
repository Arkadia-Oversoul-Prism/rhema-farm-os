#!/usr/bin/env bash
# Live negative controls for directive D3 item 14. Each defect is planted at the definition so
# every call site inherits it, the intended guard is asserted to redden, and the file is restored
# byte-identically (sha256 checked).
set -u
cd "$(git rev-parse --show-toplevel)" || exit 1
OUT=docs/programme/evidence/pulse-59
ATOMIC_URL="postgresql://rhema:rhema@127.0.0.1:55432/farmos_atomic?schema=public"
export -n DATABASE_URL || true

plant() { python3 - "$1" "$2" "$3" <<'PY'
import sys
path, old, new = sys.argv[1:4]
src = open(path).read()
assert old in src, f"plant target not found in {path}"
open(path, "w").write(src.replace(old, new, 1))
PY
}

restore() { cp "$1" "$2"; }

run_unit() { env -u DATABASE_URL -u TEST_DATABASE_URL node --import tsx --test tests/unit/ai-capture-proposal.test.ts 2>&1 | grep -E "^(✖|ℹ (tests|pass|fail))"; }
run_atomic() { env -u DATABASE_URL -u TEST_DATABASE_URL DATABASE_URL="$ATOMIC_URL" node --import tsx --test --test-concurrency=1 tests/atomicity/ai-capture.test.ts 2>&1 | grep -E "^(✖|ℹ (tests|pass|fail))"; }

control() {
  local path="$1" name="$2" runner="$3" old="$4" new="$5"
  local before after
  before=$(sha256sum "$path" | cut -d' ' -f1)
  cp "$path" /tmp/control.orig
  plant "$path" "$old" "$new" || { echo "PLANT FAILED: $name"; return 1; }
  { echo "### control: $name"; echo "planted in: $path"; "$runner"; } > "$OUT/$name.txt" 2>&1
  restore /tmp/control.orig "$path"
  after=$(sha256sum "$path" | cut -d' ' -f1)
  if [ "$before" = "$after" ]; then echo "restored byte-identically: $path ($after)"; else echo "RESTORE MISMATCH: $path"; return 1; fi
  sed -n '1,8p' "$OUT/$name.txt"
  echo "---"
}

PROPOSAL=src/lib/ai-capture/proposal.ts
REVIEW=src/lib/ai-capture/review.ts
SERVICE=src/lib/services/ai-capture.ts

echo "## baseline (unplanted)"
{ echo "### baseline: all guards green"; run_unit; run_atomic; } > "$OUT/baseline.txt" 2>&1
tail -4 "$OUT/baseline.txt"

control "$PROPOSAL" control-01-unknown-may-carry-a-value run_unit \
'    if (recorded !== undefined && recorded !== null) {' \
'    if (false) {'

control "$PROPOSAL" control-02-evidence-need-not-be-traceable run_unit \
'  if (!evidenceIsTraceable(evidenceQuote, sourceText)) {' \
'  if (false) {'

control "$REVIEW" control-03-accept-an-unread-value run_atomic \
'    if (suggestion.unknownFields.length > 0) {' \
'    if (false) {'

control "$REVIEW" control-04-unknown-becomes-zero run_atomic \
'      fields[name] = null;
      unknown.add(name);' \
'      fields[name] = 0;
      unknown.add(name);'

control "$SERVICE" control-05-cross-organisation-capture run_atomic \
'  if (!division) throw new ApiError(403, "That division is not part of your organisation.");' \
'  if (!division && false) throw new ApiError(403, "That division is not part of your organisation.");'

echo "## re-verified after every restore"
{ echo "### after-restore: all guards green again"; run_unit; run_atomic; } > "$OUT/after-restore.txt" 2>&1
tail -4 "$OUT/after-restore.txt"
