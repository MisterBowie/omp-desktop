#!/bin/sh
set -eu
cd "$(dirname "$0")/../android"
export JAVA_HOME="$HOME/.cache/omp-desktop/jdk-21/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk"
exec ./gradlew "$@"
