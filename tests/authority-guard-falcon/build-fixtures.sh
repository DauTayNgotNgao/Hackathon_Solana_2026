#!/usr/bin/env bash
# Tải và build verifier Falcon-512 của Blueshift Vector, đúng commit đã ghim, vào target/vendor (gitignore).
# Chương trình Vector đã nằm sẵn trong crate vector-testing (vector.so), không cần build.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
VENDOR="$ROOT/target/vendor"
FALCON_REV=043574ddd9aab4e9991016e4ed83a421b25f628a  # tag v0.1.0-rc.2
mkdir -p "$VENDOR"
cd "$VENDOR"
[ -d vector-falcon512 ] || git clone -q https://github.com/blueshift-gg/vector-falcon512
cd vector-falcon512
git fetch -q --tags origin
git checkout -q "$FALCON_REV"
cargo build-sbf --arch v3 --manifest-path program/Cargo.toml
ls -l target/deploy/vector_falcon512_program.so
