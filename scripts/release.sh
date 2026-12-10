#!/bin/sh
# Release metadata for the CI pipeline.
#
#   sh scripts/release.sh meta <out.env>
#
# Decides what this pipeline is releasing and writes it as dotenv lines, which GitLab hands to every
# later job as variables (see release:meta in .gitlab-ci.yml):
#
#   RELEASE_VERSION    1.9.11 for a tag; 1.9.12-develop.413 for a develop build (next patch + pipeline number)
#   RELEASE_CHANNEL    latest (a tag) or develop
#   DOCKER_TAGS        the extra tags this release is published under: "1.9,latest", or "develop"
#   RELEASE_PREVIOUS   the release before this one (a tag), or the first commit when there is none; for changelog links
#
# A tag must be vX.Y.Z, be on main, and be newer than every existing release, otherwise this fails
# and the pipeline stops before anything is published. Needs full git history (GIT_DEPTH: 0).
set -eu

SEMVER='^v[0-9]+\.[0-9]+\.[0-9]+$'

die() {
  echo "release.sh: $*" >&2
  exit 1
}

# Every vX.Y.Z tag, newest first. git compares the numbers, so v1.10.0 sorts above v1.9.0.
releases() {
  git tag --list 'v*' --sort=-v:refname | grep -E "$SEMVER" || true
}

first_commit() {
  git rev-list --max-parents=0 HEAD | tail -n 1
}

meta() {
  out=${1:-}
  [ -n "$out" ] || die "usage: release.sh meta <out.env>"
  tag=${CI_COMMIT_TAG:-}

  if [ -n "$tag" ]; then
    printf '%s\n' "$tag" | grep -Eq "$SEMVER" || die "tag '$tag' is not of the form vX.Y.Z"
    git rev-parse --verify -q origin/main >/dev/null || die "origin/main not found (is the clone shallow?)"
    git merge-base --is-ancestor "${CI_COMMIT_SHA:-HEAD}" origin/main || die "tag '$tag' is not on main"

    newest=$(releases | head -n 1)
    [ "$newest" = "$tag" ] || die "tag '$tag' is not newer than every release (newest is $newest)"

    previous=$(releases | grep -vxF "$tag" | head -n 1 || true)
    [ -n "$previous" ] || previous=$(first_commit)

    version=${tag#v}
    channel=latest
    major=${version%%.*}
    rest=${version#*.}
    minor=${rest%%.*}
    docker_tags="$major.$minor,latest"
  else
    latest=$(releases | head -n 1)
    if [ -n "$latest" ]; then
      v=${latest#v}
      major=${v%%.*}
      rest=${v#*.}
      minor=${rest%%.*}
      patch=${rest#*.}
      base="$major.$minor.$((patch + 1))"
      previous=$latest
    else
      base=0.1.0
      previous=$(first_commit)
    fi
    version="$base-develop.${CI_PIPELINE_IID:-0}"
    channel=develop
    docker_tags=develop
  fi

  {
    echo "RELEASE_VERSION=$version"
    echo "RELEASE_CHANNEL=$channel"
    echo "RELEASE_PREVIOUS=$previous"
    echo "DOCKER_TAGS=$docker_tags"
  } >"$out"
  cat "$out"
}

case "${1:-}" in
  meta)
    shift
    meta "$@"
    ;;
  *) die "usage: release.sh meta <out.env>" ;;
esac
