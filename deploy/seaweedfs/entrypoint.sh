#!/bin/sh
# Renders the SeaweedFS S3 identity file from the environment, then starts a single-node SeaweedFS
# (master + volume + filer + S3 gateway). Buckets are private; the server hands out signed URLs only.
set -eu
: "${S3_ACCESS_KEY:?S3_ACCESS_KEY is required}"
: "${S3_SECRET_KEY:?S3_SECRET_KEY is required}"
mkdir -p /etc/seaweedfs
cat > /etc/seaweedfs/s3.json <<EOF
{
  "identities": [
    {
      "name": "webster",
      "credentials": [{ "accessKey": "${S3_ACCESS_KEY}", "secretKey": "${S3_SECRET_KEY}" }],
      "actions": ["Admin", "Read", "Write", "List", "Tagging"]
    }
  ]
}
EOF
exec weed server -dir=/data -s3 -s3.config=/etc/seaweedfs/s3.json -s3.port=8333 \
  -master.volumeSizeLimitMB="${SEAWEED_VOLUME_SIZE_MB:-1024}" -volume.max="${SEAWEED_MAX_VOLUMES:-100}"
