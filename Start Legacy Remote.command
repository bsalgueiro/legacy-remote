#!/bin/bash
# Double-click this file in Finder to start the Legacy Remote bridge.
cd "$(dirname "$0")/bridge" || exit 1
if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3 is needed. macOS will offer to install it (Command Line Tools) if you run: python3"
  read -r -p "Press Return to close."
  exit 1
fi
python3 -m legacy_remote "$@"
status=$?
if [ $status -ne 0 ]; then read -r -p "Press Return to close."; fi
exit $status
