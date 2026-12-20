#!/bin/sh
# Komfort-Aufruf `ipamctl …` im Updater-Image (der Entrypoint ruft das Bundle direkt auf).
exec node /opt/ipamctl/ipamctl.mjs "$@"
