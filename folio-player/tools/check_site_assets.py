"""Check built reader assets against the operator's site before switching traffic."""
from pathlib import Path
import sys


def check(site: Path, domain: str):
    if not domain or domain == 'folio.example':
        raise ValueError('Missing production domain')
    scripts = list((site / 'assets').glob('*.js'))
    content = b'\n'.join(script.read_bytes() for script in scripts)
    if b'folio.example' in content or b'folio\\.example' in content:
        raise ValueError('Placeholder host in reader bundle. Run deploy/prepare-site.py before building.')
    for host in ('img', 'media', 'www'):
        origin = f'https://{host}.{domain}'.encode()
        if not any(origin + end in content for end in (b'/', b'"', b"'", b'`')):
            raise ValueError(f'Missing {host} host in reader bundle')
    print(f'Checked {len(scripts)} reader scripts and three production hosts.')


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    check(Path(sys.argv[1]), (root / '.local/site-domain').read_text().strip().lower())
