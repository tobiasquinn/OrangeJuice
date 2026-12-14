#!/bin/sh
set -eu
umask 077

backup_directory=${1:?Pass the protected backup directory}
stamp=$(date -u +%Y%m%dT%H%M%SZ)
manifest=$(mktemp "$backup_directory/.tags-$stamp.XXXXXX")
trap 'rm -f "$manifest"' EXIT

/opt/hn-sync/hn-sync backup "$backup_directory/tags-$stamp.sqlite" > "$manifest"
mv "$manifest" "$backup_directory/tags-$stamp.json"
