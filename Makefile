.PHONY: test-docker-profile ts-build ts-typecheck ts-lint ts-format ts-format-check ts-test ts-coverage ts-examples-readmes examples-lint examples-local examples-local-down examples-local-selftest test-local-cleanup-safety examples-local-infra-deps infra-snapshot-test docs-export-map verify-control-plane-guardrails verify-version-alignment test-verify-version-alignment verify-ts-pack verify-npm-audit verify-go-version-pin verify-ci-rubric-enforced verify-ci-install-hardening verify-ci-trigger-parity verify-deterministic-builds build-release-assets ensure-release-branches test-ensure-release-branches test-verify-release-draft-target test-verify-release-source-version test-release-recovery-pr test-check-release-baseline-ready test-resolve-release-source-ref test-publish-draft-release-assets test-verify-release-readiness test-release-workflow-changelog-preservation test-verify-ci-install-hardening test-verify-ci-trigger-parity stage-theorycloud-facetheory-subtree verify-theorycloud-facetheory-subtree sync-theorycloud-facetheory-subtree trigger-theorycloud-publish test-theorycloud-targets test-trigger-theorycloud-publish-awscurl verify-theorycloud-publish-install test-verify-theorycloud-publish-install verify-release-python-isolation test-verify-release-python-isolation test-verify-pages-deploy-tag verify-pages-workflow-order test-verify-pages-workflow-order verify-release-publish-binding test-verify-release-publish-binding test-collect-in-container-isolation test-sync-theorycloud-subtree-output-dir test-sync-release-pr-checks verify-materialization-hygiene test-verify-materialization-hygiene test-pack-dev-archive test-build-release-assets test-verify-theorycloud-facetheory-subtree test-theorycloud-subtree-destination rubric

ts-build:
	cd ts && npm run build

ts-typecheck:
	cd ts && npm run typecheck

ts-lint:
	cd ts && npm run lint

ts-format:
	cd ts && npm run format

ts-format-check:
	cd ts && npm run format:check

ts-test:
	cd ts && npm test

ts-coverage:
	cd ts && npm run coverage

ts-examples-readmes:
	cd ts && npm run verify:examples:readmes

# The four shared example invariants every Theory Cloud framework enforces, plus
# FaceTheory's own loopback-bind invariant for runnable example servers.
examples-lint:
	node scripts/examples-lint/lint.mjs

examples-local: ts-build examples-local-infra-deps
	node scripts/local/run-examples-local.mjs $(if $(strip $(ONLY)),--only '$(ONLY)')

examples-local-infra-deps:
	@for dir in infra/apptheory-ssr-site infra/apptheory-ssg-isr-site; do \
		if [ ! -d "$$dir/node_modules" ]; then \
			echo "installing $$dir dependencies"; \
			(cd "$$dir" && npm ci --ignore-scripts) || exit 1; \
		fi; \
	done

examples-local-down:
	node scripts/local/run-examples-local.mjs --down

examples-local-selftest:
	node --test scripts/local/test-examples-local.mjs

test-local-cleanup-safety:
	node --test scripts/local/test-cleanup-safety.mjs

test-docker-profile:
	node --test scripts/local/test-docker-profile.mjs

infra-snapshot-test: ts-build
	cd infra/apptheory-ssr-site && npm ci --ignore-scripts && npm test
	cd infra/apptheory-ssg-isr-site && npm ci --ignore-scripts && npm test

docs-export-map:
	./scripts/verify-docs-export-map.sh

verify-control-plane-guardrails:
	cd ts && npm run guardrail:control-plane

verify-version-alignment:
	./scripts/verify-version-alignment.sh

test-verify-version-alignment:
	./scripts/test-verify-version-alignment.sh

verify-ts-pack:
	./scripts/verify-ts-pack.sh

verify-npm-audit:
	./scripts/verify-npm-audit.sh

verify-go-version-pin:
	./scripts/verify-go-version-pin.sh

verify-ci-rubric-enforced:
	./scripts/verify-ci-rubric-enforced.sh

verify-deterministic-builds:
	./scripts/verify-deterministic-builds.sh

build-release-assets:
	./scripts/build-release-assets.sh "$$(./scripts/read-version.sh)" dist

ensure-release-branches:
	./scripts/ensure-release-branches.sh

test-ensure-release-branches:
	./scripts/test-ensure-release-branches.sh

test-verify-release-draft-target:
	./scripts/test-verify-release-draft-target.sh

test-verify-release-source-version:
	./scripts/test-verify-release-source-version.sh

test-release-recovery-pr:
	./scripts/test-release-recovery-pr.sh

test-check-release-baseline-ready:
	./scripts/test-check-release-baseline-ready.sh

test-release-workflow-changelog-preservation:
	./scripts/test-release-workflow-changelog-preservation.sh

test-resolve-release-source-ref:
	./scripts/test-resolve-release-source-ref.sh

test-publish-draft-release-assets:
	./scripts/test-publish-draft-release-assets.sh

test-verify-release-readiness:
	./scripts/test-verify-release-readiness.sh

stage-theorycloud-facetheory-subtree:
	./scripts/stage_theorycloud_facetheory_subtree.sh --output "$${THEORYCLOUD_FACETHEORY_SUBTREE_OUTPUT_DIR:-$${TMPDIR:-/tmp}/facetheory-theorycloud-$$(id -u)}"

verify-theorycloud-facetheory-subtree:
	./scripts/verify_theorycloud_facetheory_subtree.sh "$${THEORYCLOUD_FACETHEORY_SUBTREE_OUTPUT_DIR:-$${TMPDIR:-/tmp}/facetheory-theorycloud-$$(id -u)}"

sync-theorycloud-facetheory-subtree:
	./scripts/sync_theorycloud_facetheory_subtree.sh --stage "$${THEORYCLOUD_STAGE:-lab}" --output "$${THEORYCLOUD_FACETHEORY_SUBTREE_OUTPUT_DIR:-$${TMPDIR:-/tmp}/facetheory-theorycloud-$$(id -u)}"

test-pack-dev-archive:
	./scripts/test-pack-dev-archive.sh

test-build-release-assets:
	./scripts/test-build-release-assets.sh

test-verify-theorycloud-facetheory-subtree:
	./scripts/test-verify-theorycloud-facetheory-subtree.sh

test-theorycloud-subtree-destination:
	./scripts/test-theorycloud-subtree-destination.sh

trigger-theorycloud-publish:
	./scripts/trigger_theorycloud_publish.sh --stage "$${THEORYCLOUD_STAGE:-lab}"

test-theorycloud-targets:
	./scripts/test-theorycloud-targets.sh

test-trigger-theorycloud-publish-awscurl:
	./scripts/test-trigger-theorycloud-publish-awscurl.sh

verify-ci-install-hardening:
	./scripts/verify-ci-install-hardening.sh

verify-ci-trigger-parity:
	./scripts/verify-ci-trigger-parity.sh

test-verify-ci-install-hardening:
	./scripts/test-verify-ci-install-hardening.sh

test-verify-ci-trigger-parity:
	./scripts/test-verify-ci-trigger-parity.sh

verify-theorycloud-publish-install:
	./scripts/verify-theorycloud-publish-install.sh

test-verify-theorycloud-publish-install:
	./scripts/test-verify-theorycloud-publish-install.sh

verify-release-python-isolation:
	./scripts/verify-release-python-isolation.sh

test-verify-release-python-isolation:
	./scripts/test-verify-release-python-isolation.sh

test-verify-pages-deploy-tag:
	./scripts/test-verify-pages-deploy-tag.sh

verify-pages-workflow-order:
	./scripts/verify-pages-workflow-order.sh

test-verify-pages-workflow-order:
	./scripts/test-verify-pages-workflow-order.sh

verify-release-publish-binding:
	./scripts/verify-release-publish-binding.sh

test-verify-release-publish-binding:
	./scripts/test-verify-release-publish-binding.sh

test-collect-in-container-isolation:
	bash scripts/test-collect-in-container-isolation.sh

test-sync-theorycloud-subtree-output-dir:
	bash scripts/test-sync-theorycloud-subtree-output-dir.sh


test-sync-release-pr-checks:
	bash scripts/test-sync-release-pr-checks.sh

verify-materialization-hygiene:
	bash scripts/verify-materialization-hygiene.sh --root "$$(pwd)"

test-verify-materialization-hygiene:
	bash scripts/test-verify-materialization-hygiene.sh

rubric:
	bash gov-infra/verifiers/gov-verify-rubric.sh
