#!/usr/bin/env bash
# Writes its arguments to a file
out="$1"; shift
printf "%s\n" "$PWD" "$@" > "$out"
