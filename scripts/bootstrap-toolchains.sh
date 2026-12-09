#!/usr/bin/env bash
set -euo pipefail

# Non-privileged (zero sudo) toolchain bootstrap for Gather Studio's Rust/WASM/WGPU/str0m
# companion workspace and Lean 4 formal verifier.
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}"
export RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}"
export ELAN_HOME="${ELAN_HOME:-$HOME/.elan}"
export PATH="$CARGO_HOME/bin:$ELAN_HOME/bin:$PATH"

echo "[bootstrap] Workspace: $ROOT_DIR"

if ! command -v rustup >/dev/null 2>&1; then
  echo "[bootstrap] Installing rustup toolchain into $RUSTUP_HOME / $CARGO_HOME (no sudo)..."
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path --default-toolchain stable
fi

rustup toolchain install stable
rustup target add wasm32-unknown-unknown

if ! command -v wasm-pack >/dev/null 2>&1; then
  echo "[bootstrap] Installing wasm-pack..."
  cargo install wasm-pack --locked
fi

if ! command -v elan >/dev/null 2>&1; then
  echo "[bootstrap] Installing elan (Lean 4 toolchain manager)..."
  curl -sSf https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh | sh -s -- -y --no-modify-path
fi

if [ -d "$ROOT_DIR/rust" ]; then
  echo "[bootstrap] Running Rust workspace unit tests..."
  (cd "$ROOT_DIR/rust" && cargo test --workspace)
  echo "[bootstrap] Building gather-verify-wasm into public/vendor/verify-wasm..."
  mkdir -p "$ROOT_DIR/public/vendor/verify-wasm"
  (cd "$ROOT_DIR/rust/crates/gather-verify-wasm" && wasm-pack build --target web --out-dir "$ROOT_DIR/public/vendor/verify-wasm")
fi

if [ -d "$ROOT_DIR/lean" ]; then
  echo "[bootstrap] Building Lean 4 AbcConjecture verification library..."
  (cd "$ROOT_DIR/lean" && elan toolchain install "$(cat lean-toolchain)" && lake build)
fi

echo "[bootstrap] Complete."
