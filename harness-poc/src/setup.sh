#!/bin/sh
# Optional first-time setup for a fresh macOS arm64 checkout.
set -eu
umask 077
cd "$(dirname "$0")"
mkdir -p ../runtime
cd ../runtime

fetch() {
  if [ ! -f "$1" ]; then
    curl --proto '=https' --proto-redir '=https' -fLS --retry 2 "$2" -o "$1.part"
    echo "$3  $1.part" | shasum -a 256 -c -
    mv "$1.part" "$1"
  else
    echo "$3  $1" | shasum -a 256 -c -
  fi
}

fetch qwen.gguf 'https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf' \
  74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db
if [ ! -x llama-b13501/llama-server ]; then
  fetch llama.tar.gz 'https://github.com/ggml-org/llama.cpp/releases/download/b13501/llama-b13501-bin-macos-arm64.tar.gz' \
    78bea26bcfcce27b5679c032f7c1cf58017c19bddb8c7bc3f0dd96cfb5e15d90
  tar -xzf llama.tar.gz
fi
