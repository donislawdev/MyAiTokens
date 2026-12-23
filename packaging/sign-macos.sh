#!/bin/bash
# Signs the app for macOS, gets the approval of Apple for it, and puts that approval into the app. Runs on the Mac that has the key, started
# by packaging/sign.ts over SSH, with a terminal, because it asks for a password:
#   sign-macos.sh <folder with app.tar.gz> <SHA-256 of the certificate> <profile of notarytool>
# Then signed.tar.gz is beside app.tar.gz. Every step stops at the first problem, and nothing half done is handed back.
set -euo pipefail
folder=$1 wanted=$(printf '%s' "$2" | tr '[:lower:]' '[:upper:]') profile=$3
stop() { printf '\n%s\nNothing was signed.\n' "$1" >&2; exit 1; }

# A session over SSH cannot use a keychain that is open on the screen, and cannot tell whether it is. Without this, codesign fails with
# "errSecInternalComponent". The password is asked for here, because everybody on this Mac could read it in the arguments of a program.
printf '\nThe password of this Mac opens the keychain with the certificate.\n'
security unlock-keychain "$HOME/Library/Keychains/login.keychain-db" || stop 'The keychain stays closed.'

# codesign finds a certificate by its SHA-1, and this project knows it by its SHA-256.
identity=$(security find-certificate -a -c 'Developer ID Application' -Z | awk -v wanted="$wanted" '/^SHA-256 hash:/ { found = $3 } /^SHA-1 hash:/ { if (found == wanted) { print $3; exit } }')
[[ -n "$identity" ]] || stop 'The certificate of packaging/codesign.json is not on this Mac. After a renewal, the value in that file has to change too.'
xcrun notarytool history --keychain-profile "$profile" > /dev/null || stop "The service of Apple does not answer for the profile \"$profile\". In the terminal of this Mac, make it again: xcrun notarytool store-credentials \"$profile\""

work=$folder/work
rm -rf "$work" "$folder/signed.tar.gz"; mkdir "$work"
tar -xzf "$folder/app.tar.gz" -C "$work"
app="$work/My AI Tokens.app"
[[ -d "$app" ]] || stop 'The app is not in the archive.'

# Node.js inside of it keeps the signature of its authors. The "runtime" option is what Apple asks for, and the timestamp keeps the signature
# good after the certificate has ended.
codesign --verify --strict "$app/Contents/Resources/runtime/node"
codesign --force --options runtime --timestamp --sign "$identity" "$app"
codesign --verify --strict --deep "$app"

printf 'Apple looks at the app now. That takes some minutes.\n'
ditto -c -k --keepParent "$app" "$work/app.zip"
xcrun notarytool submit "$work/app.zip" --keychain-profile "$profile" --wait | tee "$work/answer.txt"
grep -q 'status: Accepted' "$work/answer.txt" || stop "Apple did not accept the app. With the id above: xcrun notarytool log <id> --keychain-profile \"$profile\""
xcrun stapler staple "$app"
xcrun stapler validate "$app"
spctl --assess --type execute "$app"

tar --uid 0 --gid 0 --no-xattrs --no-mac-metadata -czf "$folder/signed.tar.gz" -C "$work" 'My AI Tokens.app'
printf 'The app is signed, and Apple has approved it.\n'
