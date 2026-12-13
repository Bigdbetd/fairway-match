#!/usr/bin/env bash
set -euo pipefail

service=fairway-match
region=us-central1
tag=ci-candidate
project=${GCP_PROJECT_ID:?Set GCP_PROJECT_ID}
flags=(--project "$project" --region "$region" --quiet)

describe() {
  gcloud run services describe "$service" "${flags[@]}" --format=json
}

verify() {
  curl --fail --silent --show-error --max-time 15 --retry 5 \
    --retry-all-errors --retry-delay 2 "$1/api/health" |
    jq -e '.status == "ok"' > /dev/null
}

previous=$(describe)
public_url=$(jq -er '.status.url' <<< "$previous")
previous_traffic=$(jq -er '
  [.status.traffic[] | select(.percent > 0) | "\(.revisionName)=\(.percent)"]
  | if length == 0 then error("No active revision") else join(",") end
' <<< "$previous")

# ChatGPT drafted the tagged rollout and recovery flow. Branch CI verifies the script.
promotion_started=false
recover() {
  local code=$?
  trap - EXIT
  if (( code != 0 )) && [[ $promotion_started == true ]]; then
    echo "::warning::Promotion failed. Restoring Cloud Run traffic to $previous_traffic."
    if ! gcloud run services update-traffic "$service" "${flags[@]}" --to-revisions="$previous_traffic"; then
      echo "::error::Automatic rollback failed. Restore $previous_traffic in Cloud Run."
    fi
  fi
  exit "$code"
}
trap recover EXIT

gcloud run deploy "$service" --source . --no-traffic --tag "$tag" "${flags[@]}"
candidate=$(describe)
revision=$(jq -er --arg tag "$tag" '.status.traffic[] | select(.tag == $tag) | .revisionName' <<< "$candidate")
candidate_url=$(jq -er --arg tag "$tag" '.status.traffic[] | select(.tag == $tag) | .url' <<< "$candidate")
verify "$candidate_url"

promotion_started=true
gcloud run services update-traffic "$service" "${flags[@]}" --to-revisions="$revision=100"
verify "$public_url"
promotion_started=false

echo "Verified $revision at $public_url"
