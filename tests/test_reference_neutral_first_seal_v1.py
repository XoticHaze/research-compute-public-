"""No-cloud-mutation contract tests for independently approved neutral first seal."""
from __future__ import annotations
import base64
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from urllib.error import HTTPError
from unittest.mock import MagicMock, call, patch
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives import serialization
from scripts.operator import reference_neutral_first_seal_v1 as deploy


class FirstSealContractTests(unittest.TestCase):
    def test_exact_existing_account_and_merged_blob_pins(self):
        self.assertEqual(deploy.ACCOUNT, 'b33595eb85f346b0d1bf201810b4499a')
        self.assertEqual(deploy.WORKER, 'reference-release-broker-v1')
        self.assertEqual(len(deploy.EXPECTED_FILES), 6)
        self.assertEqual(deploy.EXPECTED_FILES['src/signer_vault.js'],
                         '9e37b06daf6e6deed3e0ec8100fce6904693ca3f')
        config, digest = deploy.exact_source()
        self.assertEqual(config['vars']['BROKER_SIGNER_MODE'], 'legacy-jwk-v1')
        self.assertEqual(len(digest), 64)
        self.assertEqual(set(config['exports']), {'GrantLedger', 'BrokerSignerVault'})

    def test_invalid_grant_authority_point_denied(self):
        with tempfile.TemporaryDirectory() as tmp:
            f = Path(tmp) / 'authority-public.b64'
            f.write_text(base64.b64encode(b'\x04' + b'\x00' * 64).decode())
            with self.assertRaisesRegex(deploy.Held, 'AUTHORITY_PUBLIC_P256_POINT_INVALID'):
                deploy.authority_public(f)

    def test_valid_uncompressed_grant_authority_public_is_verifiable_without_private(self):
        key = ec.generate_private_key(ec.SECP256R1())
        raw = key.public_key().public_bytes(
            serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        with tempfile.TemporaryDirectory() as tmp:
            f = Path(tmp) / 'authority-public.b64'
            f.write_text(base64.b64encode(raw).decode() + '\n')
            observed, key_id = deploy.authority_public(f)
            self.assertEqual(observed, base64.b64encode(raw).decode())
            self.assertEqual(key_id, 'sha256:' + hashlib.sha256(raw).hexdigest())

    def test_remote_active_version_requires_one_exact_100_percent(self):
        active = 'd0a7a738-739d-4570-84f5-549c711e58c3'
        with patch.object(deploy, 'run', return_value=json.dumps({
                'versions': [{'version_id': active, 'percentage': 100}]})):
            self.assertEqual(deploy.deployment_status('wrangler'), active)
        for versions in (
            [{'version_id': active, 'percentage': 50},
             {'version_id': active, 'percentage': 50}],
            [{'version_id': active, 'percentage': 90}],
            [{'version_id': 'invalid', 'percentage': 100}],
        ):
            with patch.object(deploy, 'run', return_value=json.dumps({'versions': versions})):
                with self.assertRaises(deploy.Held):
                    deploy.deployment_status('wrangler')

    def test_existing_signer_verifier_or_vault_not_rotated(self):
        active = 'd0a7a738-739d-4570-84f5-549c711e58c3'
        base = {'GRANT_LEDGER': {'name': 'GRANT_LEDGER',
                                 'class_name': 'GrantLedger',
                                 'namespace_id': 'original'},
                'ALLOWED_JOB_WORKFLOW_SHA': {'text': deploy.WORKFLOW_SHA},
                'ALLOWED_JOB_WORKFLOW_REF': {
                    'text': 'XoticHaze/research-compute-public-/.github/workflows/secure-compute-harness-v1.yml@'
                            + deploy.WORKFLOW_SHA},
                'MAX_ADMISSION_SECONDS': {'text': '300'},
                'MAX_INTENT_SECONDS': {'text': '259200'}}
        with patch.object(deploy, 'deployment_status', return_value=active), \
             patch.object(deploy, 'live_bindings', return_value=base):
            self.assertEqual(deploy.preflight('wrangler', active)[1], base['GRANT_LEDGER'])
        for name in ('BROKER_SIGNING_PRIVATE_JWK', 'AUTHORITY_PUBLIC_B64',
                     'BROKER_SIGNER_VAULT', 'BROKER_FIRST_SEAL_APPROVAL_ID'):
            with patch.object(deploy, 'deployment_status', return_value=active), \
                 patch.object(deploy, 'live_bindings',
                              return_value=dict(base, **{name: {'name': name}})):
                with self.assertRaisesRegex(deploy.Held, 'POSSIBLE_PRIOR_SIGNER_OR_SEAL'):
                    deploy.preflight('wrangler', active)

    def test_wrong_grant_ledger_namespace_or_live_workflow_pin_cannot_deploy(self):
        active = 'd0a7a738-739d-4570-84f5-549c711e58c3'
        for binding_set in (
            {'GRANT_LEDGER': {'class_name':'GrantLedger'}},
            {'GRANT_LEDGER': {'class_name':'GrantLedger', 'namespace_id':'original'},
             'ALLOWED_JOB_WORKFLOW_SHA': {'text':'0'*40}},
        ):
            with patch.object(deploy, 'deployment_status', return_value=active), patch.object(deploy, 'live_bindings', return_value=binding_set):
                with self.assertRaises(deploy.Held):
                    deploy.preflight('wrangler', active)

    def test_unapproved_stage_and_rollback_shortcuts_absent(self):
        source = Path(deploy.__file__).read_text()
        self.assertNotIn("'versions', 'upload'", source)
        self.assertNotIn("'secret', 'put'", source)
        self.assertNotIn("'rollback'", source)
        self.assertIn("'deploy', '--strict'", source)
        self.assertIn('APPROVE_', source)
        self.assertIn('AMBIENT_BEARER_OVERRIDE_REFUSED', source)

    def test_cannot_select_original_account_via_unreviewed_env(self):
        with patch.dict(deploy.os.environ, {'CLOUDFLARE_ACCOUNT_ID':
                        'ce43cd7b917d98a4bb4866d30eed99c0'}, clear=True):
            with self.assertRaisesRegex(deploy.Held, 'NEUTRAL_ACCOUNT_ENV_NOT_SELECTED'):
                deploy.wrangler()


    def test_cli_utf8_independent_of_windows_locale(self):
        expected = '👋 ⛅ ┌─┐ ' + deploy.ACCOUNT
        payload = expected.encode('utf-8')
        with patch.object(deploy.subprocess, 'run', return_value=
                          deploy.subprocess.CompletedProcess(['wrangler'], 0, payload, b'\x8f')) as run:
            self.assertEqual(deploy.run(['wrangler', 'whoami']), expected)
            self.assertNotIn('text', run.call_args.kwargs)
            self.assertNotIn('encoding', run.call_args.kwargs)
        self.assertEqual(deploy.run([deploy.sys.executable, '-c',
                                     'import sys; sys.stdout.buffer.write(' + repr(payload) + ')']),
                         expected)

    def test_malformed_or_missing_cli_output_fails_closed(self):
        for output, reason in ((b'\x8f', 'NEUTRAL_CLI_OUTPUT_NOT_UTF8'),
                               (None, 'NEUTRAL_CLI_FAILED'),
                               (b'x' * 100000, 'NEUTRAL_CLI_FAILED')):
            with patch.object(deploy.subprocess, 'run', return_value=
                              deploy.subprocess.CompletedProcess(['wrangler'], 0, output, b'')):
                with self.assertRaisesRegex(deploy.Held, reason):
                    deploy.run(['wrangler', 'whoami'])

    def test_windows_readonly_uses_cached_exact_npx_and_existing_neutral_oauth(self):
        prefix = ('npx.cmd', '--no-install', 'wrangler@4.135.0')
        active = 'd0a7a738-739d-4570-84f5-549c711e58c3'
        with patch.dict(deploy.os.environ, {'CLOUDFLARE_ACCOUNT_ID': deploy.ACCOUNT}, clear=True), \
             patch.object(deploy.sys, 'platform', 'win32'), \
             patch.object(deploy.shutil, 'which', side_effect=lambda name:
                          'npx.cmd' if name == 'npx.cmd' else None), \
             patch.object(deploy, 'run', side_effect=[
                 '4.135.0', deploy.ACCOUNT,
                 json.dumps({'versions': [{'version_id': active, 'percentage': 100}]})]) as run:
            executable = deploy.wrangler(read_only=True)
            self.assertEqual(executable, prefix)
            self.assertEqual(deploy.deployment_status(executable), active)
            self.assertEqual(run.call_args_list, [
                call([*prefix, '--version'], timeout=15),
                call([*prefix, 'whoami'], timeout=35),
                call([*prefix, 'deployments', 'status', '--json', '--name', deploy.WORKER])])

    def test_no_npx_for_deploy_or_ambient_bearer(self):
        with patch.dict(deploy.os.environ, {'CLOUDFLARE_ACCOUNT_ID': deploy.ACCOUNT}, clear=True), \
             patch.object(deploy.sys, 'platform', 'win32'), \
             patch.object(deploy.shutil, 'which', side_effect=lambda name:
                          'npx.cmd' if name == 'npx.cmd' else None), \
             patch.object(deploy, 'run') as run:
            with self.assertRaisesRegex(deploy.Held, 'WRANGLER_NOT_INSTALLED'):
                deploy.wrangler()
            deploy.os.environ['CLOUDFLARE_API_TOKEN'] = 'synthetic'
            with self.assertRaisesRegex(deploy.Held, 'AMBIENT_BEARER_OVERRIDE_REFUSED'):
                deploy.wrangler(read_only=True)
            run.assert_not_called()

    def test_inspect_discovers_then_rechecks_and_never_deploys(self):
        active = 'd0a7a738-739d-4570-84f5-549c711e58c3'
        cli = ('npx.cmd', '--no-install', 'wrangler@4.135.0')
        output = StringIO()
        with patch.object(deploy.sys, 'argv', ['helper', 'inspect']), \
             patch.object(deploy, 'exact_source', return_value=({}, 'a'*64)), \
             patch.object(deploy, 'wrangler', return_value=cli) as wrangler, \
             patch.object(deploy, 'deployment_status', side_effect=[active, active]) as status, \
             patch.object(deploy, 'preflight', return_value=(active, {})) as preflight, \
             patch.object(deploy, 'public_proof', return_value={'health_http': 200, 'key_http': 503}), \
             patch.object(deploy, 'approval') as approve, \
             patch.object(deploy.subprocess, 'run') as run, redirect_stdout(output):
            self.assertEqual(deploy.main(), 0)
        wrangler.assert_called_once_with(read_only=True)
        preflight.assert_called_once_with(cli, active)
        self.assertEqual(status.call_args_list, [call(cli), call(cli)])
        run.assert_not_called()
        approve.assert_not_called()
        self.assertIn('CC809_KEY_HTTP=503', output.getvalue())
        self.assertIn('CC809_CREDENTIAL_NEUTRAL_WRITE_DENY=REQUIRES_INDEPENDENT_REVIEW', output.getvalue())

    def test_deploy_still_requires_explicit_predecessor(self):
        with patch.object(deploy.sys, 'argv', ['helper', 'deploy']), \
             patch.object(deploy, 'exact_source', return_value=({}, 'a'*64)), \
             patch.object(deploy, 'wrangler', return_value='wrangler') as wrangler, \
             patch.object(deploy, 'deployment_status') as status, \
             patch.object(deploy, 'approval') as approve, redirect_stdout(StringIO()):
            with self.assertRaisesRegex(deploy.Held, 'EXACT_OBSERVED_ACTIVE_VERSION_REQUIRED'):
                deploy.main()
        wrangler.assert_called_once_with(read_only=False)
        status.assert_not_called()
        approve.assert_not_called()

    def test_dryrun_fixed_candidate_without_secret_or_approval(self):
        active = 'd0a7a738-739d-4570-84f5-549c711e58c3'
        cli = ('npx.cmd', '--no-install', 'wrangler@4.135.0')
        output = StringIO()
        def local_bundle(argv, *, cwd, timeout):
            self.assertEqual(argv, [*cli, 'deploy', '--strict', '--dry-run',
                                   '--config', str(cwd / 'wrangler.jsonc')])
            self.assertEqual(timeout, 90)
            self.assertEqual(set(p.name for p in cwd.iterdir()), {'src', 'wrangler.jsonc'})
            self.assertEqual(json.loads((cwd / 'wrangler.jsonc').read_text())
                             ['vars']['BROKER_SIGNER_MODE'], 'vault-v1')
            self.assertEqual(set(p.name for p in (cwd / 'src').iterdir()),
                             {'index.js', 'intent.js', 'placement.js', 'ticket.js', 'signer_vault.js'})
            return 'dry run only'
        with patch.object(deploy.sys, 'argv', ['helper', 'dry-run',
                          '--expected-active-version', active, '--authority-public-file', 'public.b64']), \
             patch.object(deploy, 'wrangler', return_value=cli) as wrangler, \
             patch.object(deploy, 'preflight', return_value=(active, {})), \
             patch.object(deploy, 'authority_public', return_value=('public', 'sha256:'+'a'*64)), \
             patch.object(deploy, 'run', side_effect=local_bundle) as run, \
             patch.object(deploy, 'deployment_status', return_value=active), \
             patch.object(deploy, 'approval') as approve, \
             patch.object(deploy.secrets, 'token_hex') as secret, \
             patch.object(deploy.subprocess, 'run') as subprocess_run, redirect_stdout(output):
            self.assertEqual(deploy.main(), 0)
        wrangler.assert_called_once_with(read_only=True)
        run.assert_called_once()
        approve.assert_not_called()
        secret.assert_not_called()
        subprocess_run.assert_not_called()
        self.assertIn('CC809_DRYRUN=PASS', output.getvalue())
        self.assertIn('CC809_DRYRUN_RELEASE_ADMISSION=NOT_GRANTED', output.getvalue())

    def test_dryrun_refuses_changed_live_version(self):
        with patch.object(deploy, 'run', return_value='dry run only'), \
             patch.object(deploy, 'deployment_status', return_value='changed'):
            with self.assertRaisesRegex(deploy.Held, 'ACTIVE_VERSION_CHANGED_DURING_DRYRUN'):
                deploy.candidate_dryrun('wrangler', Path('wrangler.jsonc'), 'expected')

    def test_public_probe_distinguishes_http_503_from_unavailable(self):
        response = MagicMock()
        response.__enter__.return_value.status = 200
        response.__enter__.return_value.read.return_value = b'{"ok":true}'
        denied = HTTPError(deploy.PUBLIC_BASE + '/v1/public-key', 503, 'unavailable', {}, None)
        with patch.object(deploy, 'urlopen', side_effect=[response, denied]):
            self.assertEqual(deploy.public_proof(), {'health_http': 200, 'key_http': 503})
        with patch.object(deploy, 'urlopen', side_effect=OSError):
            self.assertEqual(deploy.public_proof(), {'health_http': 'UNAVAILABLE', 'key_http': 'UNAVAILABLE'})

if __name__ == '__main__':
    unittest.main()
