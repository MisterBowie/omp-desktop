#!/bin/sh
set -eu
cd "$(dirname "$0")/../android"

# Check the executable wrapper before it can download and verify the distribution.
printf '%s  %s\n' ad16bca46cb71bb5887c546860d93992aeee35c1fdaf4a242b0a612375d937e0 \
    gradle/wrapper/gradle-wrapper.jar | shasum -a 256 -c -
grep -Fxq 'distributionSha256Sum=94da89692fc3ca6d2d0ce6bb48548762ea0f1897ba444286f5c7f3759c7af651' \
    gradle/wrapper/gradle-wrapper.properties
exec ./gradlew --no-daemon --no-build-cache --no-configuration-cache \
    --dependency-verification strict :app:assembleRelease "$@"
