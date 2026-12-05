#!/usr/bin/env python3
"""Copies the Tara voice agent from the old ElevenLabs account into a new one (same voice, script and questions).

Run on the server as root:   python3 deploy/copy-tara.py
It reads the old account's key and agent id from the old app's .env, asks for the new account's API key (hidden),
saves a backup of the old agent in /root/tara-backup/, adds the same voice to the new account, creates the agent
there and prints the new agent id. Nothing in the old account is changed. Keys are never printed.
"""
import getpass
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

API = 'https://api.elevenlabs.io'
OLD_ENVS = ['/var/www/interview-eyelevel/vps/.env', '/var/www/interview-eyelevel/.env']
BACKUP_DIR = '/root/tara-backup'


class ApiError(Exception):
    pass


def call(method, path, key, body=None):
    req = urllib.request.Request(
        API + path,
        method=method,
        headers={'xi-api-key': key, 'Content-Type': 'application/json'},
        data=json.dumps(body).encode() if body is not None else None,
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        detail = e.read()[:500].decode(errors='replace')
        raise ApiError(f'{method} {path.split("?")[0]} -> {e.code}: {detail}') from None
    except urllib.error.URLError as e:
        raise ApiError(f'{method} {path.split("?")[0]} -> network error: {e.reason}') from None


def env_value(path, name):
    for line in open(path, encoding='utf-8'):
        if line.startswith(name + '='):
            return line.split('=', 1)[1].strip().strip('"').strip("'")
    return ''


def stop(msg):
    print('STOPPED:', msg)
    sys.exit(1)


def main():
    old_env = next((p for p in OLD_ENVS if os.path.exists(p)), None)
    if not old_env:
        stop('the old app .env was not found')
    old_key = env_value(old_env, 'ELEVENLABS_API_KEY')
    old_agent = env_value(old_env, 'ELEVENLABS_AGENT_ID')
    if not old_key or not old_agent:
        stop(f'ELEVENLABS_API_KEY / ELEVENLABS_AGENT_ID missing in {old_env}')

    new_key = os.environ.get('XI_NEW') or getpass.getpass('New ElevenLabs API key (hidden): ').strip()
    if not new_key:
        stop('no new key given')
    if new_key == old_key:
        stop('that is the OLD account key; paste the key of the NEW account')

    # 1. the new key works and may use agents
    try:
        call('GET', '/v1/convai/agents?page_size=1', new_key)
        print('1. New key works (agents: ok)')
    except ApiError as e:
        stop(f'the new key cannot read agents. Give the key "ElevenLabs Agents" access (or full access).\n   {e}')

    # 2. read the old agent and keep a backup
    try:
        old = call('GET', f'/v1/convai/agents/{urllib.parse.quote(old_agent)}', old_key)
    except ApiError as e:
        stop(f'could not read the old Tara agent.\n   {e}')
    os.makedirs(BACKUP_DIR, exist_ok=True)
    backup = os.path.join(BACKUP_DIR, 'tara-full.json')
    with open(backup, 'w', encoding='utf-8') as f:
        json.dump(old, f, indent=1)
    cc = old.get('conversation_config') or {}
    voice = (cc.get('tts') or {}).get('voice_id', '')
    print(f'2. Old agent read: "{old.get("name")}", voice {voice}. Backup: {backup}')

    # 3. the same voice in the new account (library voices must be added before an agent can use them)
    voice_ok = False
    try:
        call('GET', f'/v1/voices/{voice}', new_key)
        voice_ok = True
        print('3. Voice already in the new account')
    except ApiError:
        try:
            name = call('GET', f'/v1/voices/{voice}', old_key).get('name', '')
            search = name.split(' ')[0] if name else ''
            found = call('GET', '/v1/shared-voices?' + urllib.parse.urlencode({'search': search, 'page_size': 100}), new_key)
            hit = [v for v in found.get('voices', []) if v.get('voice_id') == voice]
            if not hit:
                print(f'3. WARNING: voice "{name}" not found in the voice library from the new account')
            else:
                call('POST', f'/v1/voices/add/{hit[0]["public_owner_id"]}/{voice}', new_key, {'new_name': f'Tara - {search or "voice"}'})
                voice_ok = True
                print(f'3. Voice "{name}" added to the new account')
        except ApiError as e:
            print(f'3. WARNING: could not add the voice (a paid plan and "Voices" write access are needed).\n   {e}')
    if not voice_ok:
        stop('fix the voice first (see above), then run this again. Nothing was created.')

    # 4. create the agent in the new account
    prompt = (cc.get('agent') or {}).get('prompt') or {}
    for k in ('tool_ids', 'knowledge_base', 'mcp_server_ids', 'native_mcp_server_ids'):
        prompt.pop(k, None)
    prompt['tools'] = [t for t in prompt.get('tools') or [] if t.get('type') == 'system']  # keep end-call etc.
    ps = old.get('platform_settings') or {}
    ps.pop('workspace_overrides', None)
    try:
        new = call('POST', '/v1/convai/agents/create', new_key, {'name': old.get('name') or 'Tara', 'conversation_config': cc, 'platform_settings': ps})
    except ApiError as e:
        stop(f'creating the agent failed.\n   {e}')
    print('4. Agent created')
    print()
    print('NEW AGENT ID:', new.get('agent_id'))
    print('Next: admin panel -> Settings -> Integrations -> ElevenLabs: paste the new key and this agent id, then Test.')


if __name__ == '__main__':
    main()
