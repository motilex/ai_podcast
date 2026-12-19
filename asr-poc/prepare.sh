#!/bin/sh
# Optional on this machine. Restore the pinned browser bundle and model files.
set -eu
cd "$(dirname "$0")"
model=Xenova/whisper-base.en
revision=95bf40a508535962c6483ead40270b2e32267508
mkdir -p "assets/$model/onnx"
cd assets

fetch_asset() {
  if [ ! -f "$1" ]; then
    curl --proto '=https' -fSL --retry 2 "$2" -o "$1.part"
    mv "$1.part" "$1"
  fi
}

archive=transformers-3.8.1.tgz
fetch_asset "$archive" "https://registry.npmjs.org/@huggingface/transformers/-/$archive"
echo "207714c36765b87accfd9b7b0672c3505805af97140990e0d9f8ac6e3cd5471e  $archive" | shasum -a 256 -c -
tar -xzf "$archive" --strip-components 2 package/dist/transformers.min.js \
  package/dist/ort-wasm-simd-threaded.jsep.mjs package/dist/ort-wasm-simd-threaded.jsep.wasm

cd "$model"
for name in config.json generation_config.json preprocessor_config.json tokenizer.json tokenizer_config.json \
  onnx/encoder_model_quantized.onnx onnx/decoder_model_merged_quantized.onnx; do
  fetch_asset "$name" "https://huggingface.co/$model/resolve/$revision/$name"
done
shasum -a 256 -c - <<'CHECKSUMS'
5c390f2c6ba84ddeb7e362cd8b2123832911407850174e64d7081ccc36df2d64  config.json
1e57ed56ad1bd7f08a49ece7fe7daada674573805a35f8bdbbe68380aab5b1ee  generation_config.json
a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d  preprocessor_config.json
c6ee8f089220a5b1188f6426456772572671c6141ae007eecb83c6a8349f5deb  tokenizer.json
e082c1ad251541bf277967a703252cddd4bb37a71a43737e03d050c22ec08238  tokenizer_config.json
d0d4e59e2842617b39787cece73d7e8f76f99b1697d3386c0e682eca2269f4a1  onnx/encoder_model_quantized.onnx
a25afc5858a20aabb7652cb2d555996ebe10691a69bbdb423d5073d52f060325  onnx/decoder_model_merged_quantized.onnx
CHECKSUMS
