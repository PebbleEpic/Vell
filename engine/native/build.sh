#!/bin/sh
set -eu
cd "$(dirname "$0")/search"
export BLOOD_TOOLCHAIN=local BLOOD_CPU=generic
case "$(blood --version)" in "blood 0.0.28 "*) ;; *) echo "Blood 0.0.28 required" >&2; exit 1;; esac
blood check
BLOOD_NO_VERDICT_CACHE=1 blood test
blood lint
blood build --release -o ../bin/vell-core-linux-x64
sha256sum ../bin/vell-core-linux-x64 | cut -d' ' -f1 > ../bin/SHA256
