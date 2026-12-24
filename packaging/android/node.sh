#!/usr/bin/env bash
# Makes the Node.js that is in the package for Android, because nodejs.org has none: from the source of the version in packaging/runtime.json,
# with the compiler of the Android NDK. It takes hours, so .github/workflows/android-node.yml does it, once for each version.
#
#   packaging/android/node.sh <arm64|x64> <folder for the result>
#
# It follows android-configure of Node.js, which has no place for more options.
set -euo pipefail

processor=$1
result=$(realpath --canonicalize-missing "$2")
here=$(cd "$(dirname "$0")" && pwd)
of() { node -p "require('$here/../runtime.json')$1"; }
version=$(of .version)
# The oldest Android that the app runs on, which packaging/android.ts has too.
oldest=29

case $processor in
  arm64) target=aarch64-linux-android ;;
  x64) target=x86_64-linux-android ;;
  *) echo "There is no Android for $processor." >&2 && exit 1 ;;
esac

work=$(mktemp -d)
cd "$work"
source=node-v$version
curl --fail --silent --show-error --location --retry 3 -o "$source.tar.xz" "https://nodejs.org/dist/v$version/$source.tar.xz"
echo "$(of ".sha256['tar.xz']")  $source.tar.xz" | sha256sum --check
tar -xf "$source.tar.xz"
cd "$source"

# What Node.js itself changes for Android.
python3 android_configure.py patch
if grep -q 'define V8_TRAP_HANDLER_SUPPORTED true' deps/v8/src/trap-handler/trap-handler.h; then
  echo 'The change that comes with Node.js does not fit its own source.' >&2
  exit 1
fi
# zlib asks a library about the processor that the NDK does not have any more. The way for Linux works on every Android since 4.3.
grep -q ARMV8_OS_ANDROID deps/zlib/zlib.gyp
sed -i 's/ARMV8_OS_ANDROID/ARMV8_OS_LINUX/' deps/zlib/zlib.gyp

ndk=$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin
# With `ccache` in front when there is one, for whoever tries something out.
fast=$(command -v ccache || true)
export CC="$fast $ndk/$target$oldest-clang" CXX="$fast $ndk/$target$oldest-clang++"
# Programs that run during the build, made by the same compiler for the computer it runs on.
export CC_host="$fast $ndk/clang" CXX_host="$fast $ndk/clang++"
export AR="$ndk/llvm-ar" AR_host="$ndk/llvm-ar" LDFLAGS=-latomic
export GYP_DEFINES="target_arch=$processor v8_target_arch=$processor android_target_arch=$processor host_os=linux OS=android android_ndk_path=$ANDROID_NDK_HOME"

# The same as android-configure, and:
# - its C++ library inside, so that the program needs nothing but Android,
# - English only, as the app is,
# - without npm, and without the dates of a newer JavaScript, which need another compiler.
./configure --dest-cpu="$processor" --dest-os=android --cross-compiling --openssl-no-asm \
  --partly-static --with-intl=small-icu --without-npm --v8-disable-temporal-support
make -C out BUILDTYPE=Release ${KEEP_GOING:+-k} -j"$(nproc)" node

program=out/Release/node
"$ndk/llvm-strip" "$program"
"$ndk/llvm-readelf" --dynamic --program-headers --wide "$program"
mkdir -p "$result"
cp "$program" LICENSE "$result/"
rm -rf "$work"
