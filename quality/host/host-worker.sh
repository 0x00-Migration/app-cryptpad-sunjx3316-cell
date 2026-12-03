#!/bin/sh
IFS= read -r line || exit 1
printf 'saved %s\n' "$line"
