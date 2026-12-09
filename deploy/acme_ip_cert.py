#!/usr/bin/env python3
"""
ACME v2 Let's Encrypt Public SSL Certificate Client (DNS Domains & Short-Lived Public IPs).
Issues and auto-renews publicly trusted X.509 certificates for DNS domain names (90-day standard)
and bare IPv4/IPv6 addresses (`shortlived` profile) via HTTP-01 challenge, using only Python
stdlib + `cryptography`.
"""

import argparse
import base64
import datetime
import hashlib
import ipaddress
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from typing import Any, Dict, Optional, Tuple

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from cryptography.x509.oid import NameOID

LETSENCRYPT_DIRECTORY = "https://acme-v02.api.letsencrypt.org/directory"
TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]+$")
DOMAIN_RE = re.compile(r"^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$")


def log(level: str, msg: str) -> None:
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    print(f"[{now}] [{level}] {msg}", flush=True)


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def write_atomic(path: str, content: bytes, mode: int) -> None:
    tmp_path = f"{path}.tmp.{os.getpid()}"
    fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp_path, mode)
        os.replace(tmp_path, path)
    except Exception:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
        raise


def load_or_create_account_key(key_path: str) -> ec.EllipticCurvePrivateKey:
    os.makedirs(os.path.dirname(key_path), mode=0o755, exist_ok=True)
    if os.path.exists(key_path):
        with open(key_path, "rb") as f:
            key = serialization.load_pem_private_key(f.read(), password=None)
        if not isinstance(key, ec.EllipticCurvePrivateKey):
            raise TypeError(f"Account key at {key_path} is not an EC private key")
        return key

    log("INFO", f"Creating new EC P-256 ACME account key at {key_path}")
    key = ec.generate_private_key(ec.SECP256R1())
    pem = key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    write_atomic(key_path, pem, 0o600)
    return key


def should_renew(
    cert_path: str,
    target_type: str,
    target_value: str,
    min_hours: float,
    force: bool,
) -> bool:
    if force:
        log("INFO", "Force issuance requested (--force)")
        return True
    if not os.path.exists(cert_path):
        log("INFO", f"No existing certificate found at {cert_path}; issuing new certificate")
        return True

    try:
        with open(cert_path, "rb") as f:
            cert = x509.load_pem_x509_certificate(f.read())
        if cert.issuer == cert.subject:
            log("INFO", "Existing certificate is self-signed; replacing with ACME public certificate")
            return True

        san = cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        if target_type == "ip":
            target_ip = ipaddress.ip_address(target_value)
            san_ips = san.get_values_for_type(x509.IPAddress)
            if target_ip not in san_ips:
                log("WARN", f"Existing certificate SAN {san_ips} does not contain {target_ip}; re-issuing")
                return True
        else:
            san_dns = [d.lower() for d in san.get_values_for_type(x509.DNSName)]
            if target_value.lower() not in san_dns:
                log("WARN", f"Existing certificate SAN {san_dns} does not contain {target_value}; re-issuing")
                return True

        now = datetime.datetime.now(datetime.timezone.utc)
        remaining_hours = (cert.not_valid_after_utc - now).total_seconds() / 3600.0
        log(
            "INFO",
            f"Existing certificate for {target_value} valid until {cert.not_valid_after_utc.isoformat()} "
            f"({remaining_hours:.1f}h remaining, threshold={min_hours:.1f}h)",
        )
        return remaining_hours <= min_hours
    except Exception as exc:
        log("WARN", f"Failed to inspect existing certificate ({exc}); re-issuing")
        return True


class AcmeClient:
    def __init__(self, directory_url: str, account_key: ec.EllipticCurvePrivateKey) -> None:
        self.directory_url = directory_url
        self.account_key = account_key
        self.nonce: Optional[str] = None
        self.account_url: Optional[str] = None

        pub_nums = account_key.public_key().public_numbers()
        self.jwk: Dict[str, str] = {
            "crv": "P-256",
            "kty": "EC",
            "x": b64url(pub_nums.x.to_bytes(32, "big")),
            "y": b64url(pub_nums.y.to_bytes(32, "big")),
        }
        canonical_jwk = json.dumps(self.jwk, sort_keys=True, separators=(",", ":")).encode("utf-8")
        self.thumbprint = b64url(hashlib.sha256(canonical_jwk).digest())

        with urllib.request.urlopen(self.directory_url, timeout=20) as resp:
            self.directory: Dict[str, Any] = json.loads(resp.read().decode("utf-8"))

    def _fetch_nonce(self) -> str:
        req = urllib.request.Request(self.directory["newNonce"], method="HEAD")
        with urllib.request.urlopen(req, timeout=15) as resp:
            nonce = resp.headers.get("Replay-Nonce")
            if not nonce:
                raise RuntimeError("ACME server did not return Replay-Nonce")
            return nonce

    def _sign_jws(self, url: str, payload: Optional[Dict[str, Any]], use_jwk: bool, nonce: str) -> bytes:
        protected: Dict[str, Any] = {"alg": "ES256", "nonce": nonce, "url": url}
        if use_jwk:
            protected["jwk"] = self.jwk
        else:
            if not self.account_url:
                raise RuntimeError("ACME account URL (kid) not initialized")
            protected["kid"] = self.account_url

        protected_b64 = b64url(json.dumps(protected, separators=(",", ":")).encode("utf-8"))
        if payload is None:
            payload_b64 = ""
        else:
            payload_b64 = b64url(json.dumps(payload, separators=(",", ":")).encode("utf-8"))

        signing_input = f"{protected_b64}.{payload_b64}".encode("ascii")
        der_sig = self.account_key.sign(signing_input, ec.ECDSA(hashes.SHA256()))
        r, s = decode_dss_signature(der_sig)
        raw_sig = r.to_bytes(32, "big") + s.to_bytes(32, "big")

        body = {
            "protected": protected_b64,
            "payload": payload_b64,
            "signature": b64url(raw_sig),
        }
        return json.dumps(body, separators=(",", ":")).encode("utf-8")

    def post(
        self,
        url: str,
        payload: Optional[Dict[str, Any]],
        use_jwk: bool = False,
        accept: str = "application/json",
    ) -> Tuple[bytes, Any]:
        for attempt in range(3):
            nonce = self.nonce or self._fetch_nonce()
            self.nonce = None
            jws_bytes = self._sign_jws(url, payload, use_jwk=use_jwk, nonce=nonce)
            req = urllib.request.Request(
                url,
                data=jws_bytes,
                method="POST",
                headers={
                    "Content-Type": "application/jose+json",
                    "Accept": accept,
                    "User-Agent": "lameichezhu-acme-client/2.0",
                },
            )
            try:
                with urllib.request.urlopen(req, timeout=25) as resp:
                    self.nonce = resp.headers.get("Replay-Nonce")
                    return resp.read(), resp.headers
            except urllib.error.HTTPError as err:
                self.nonce = err.headers.get("Replay-Nonce")
                err_body = err.read().decode("utf-8", errors="replace")
                if "badNonce" in err_body and attempt < 2:
                    log("WARN", "ACME badNonce encountered; retrying with fresh nonce")
                    continue
                raise RuntimeError(f"ACME HTTP {err.code} on {url}: {err_body}") from err

        raise RuntimeError(f"ACME request failed after retries: {url}")

    def register_account(self) -> None:
        _, headers = self.post(
            self.directory["newAccount"],
            payload={"termsOfServiceAgreed": True},
            use_jwk=True,
        )
        location = headers.get("Location")
        if not location:
            raise RuntimeError("ACME newAccount response missing Location header")
        self.account_url = location
        log("INFO", f"ACME account active: {self.account_url}")


def build_csr(target_type: str, target_value: str) -> Tuple[ec.EllipticCurvePrivateKey, bytes]:
    leaf_key = ec.generate_private_key(ec.SECP256R1())
    if target_type == "ip":
        target_ip = ipaddress.ip_address(target_value)
        subject = x509.Name([])
        san_entries = [x509.IPAddress(target_ip)]
        san_critical = True
    else:
        subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, target_value)])
        san_entries = [x509.DNSName(target_value)]
        san_critical = False

    csr = (
        x509.CertificateSigningRequestBuilder()
        .subject_name(subject)
        .add_extension(x509.SubjectAlternativeName(san_entries), critical=san_critical)
        .sign(leaf_key, hashes.SHA256())
    )
    return leaf_key, csr.public_bytes(serialization.Encoding.DER)


def issue_certificate(
    target_type: str,
    target_value: str,
    webroot: str,
    cert_dir: str,
    account_key_path: str,
    directory_url: str,
    profile: str,
) -> None:
    os.makedirs(cert_dir, mode=0o755, exist_ok=True)
    privkey_path = os.path.join(cert_dir, "privkey.pem")
    fullchain_path = os.path.join(cert_dir, "fullchain.pem")

    account_key = load_or_create_account_key(account_key_path)
    client = AcmeClient(directory_url=directory_url, account_key=account_key)

    profiles = client.directory.get("meta", {}).get("profiles", {})
    if profile and profile not in profiles:
        raise RuntimeError(f"ACME CA does not advertise profile '{profile}'. Available: {list(profiles.keys())}")

    client.register_account()

    order_payload: Dict[str, Any] = {
        "identifiers": [{"type": target_type, "value": target_value}],
    }
    if profile:
        order_payload["profile"] = profile

    log("INFO", f"Creating ACME order for {target_type}={target_value} (profile={profile or 'default'})")
    order_raw, order_headers = client.post(client.directory["newOrder"], payload=order_payload)
    order_url = order_headers.get("Location")
    order = json.loads(order_raw.decode("utf-8"))
    if not order_url:
        raise RuntimeError("ACME newOrder missing Location header")

    challenge_dir = os.path.join(webroot, ".well-known", "acme-challenge")
    os.makedirs(challenge_dir, mode=0o755, exist_ok=True)

    for authz_url in order.get("authorizations", []):
        authz_raw, _ = client.post(authz_url, payload=None)
        authz = json.loads(authz_raw.decode("utf-8"))
        if authz.get("status") == "valid":
            log("INFO", f"Authorization already valid: {authz_url}")
            continue

        http_challenges = [c for c in authz.get("challenges", []) if c.get("type") == "http-01"]
        if not http_challenges:
            raise RuntimeError(f"No http-01 challenge offered for {target_value}: {authz}")

        challenge = http_challenges[0]
        token = challenge["token"]
        if not TOKEN_RE.match(token):
            raise RuntimeError(f"Unsafe ACME challenge token rejected: {token!r}")

        token_path = os.path.join(challenge_dir, token)
        key_authorization = f"{token}.{client.thumbprint}".encode("ascii")
        write_atomic(token_path, key_authorization, 0o644)
        log("INFO", f"Wrote HTTP-01 token to {token_path}; triggering ACME validation")

        try:
            client.post(challenge["url"], payload={})
            for _ in range(30):
                time.sleep(2)
                poll_raw, _ = client.post(authz_url, payload=None)
                poll_authz = json.loads(poll_raw.decode("utf-8"))
                status = poll_authz.get("status")
                if status == "valid":
                    log("INFO", f"HTTP-01 validation succeeded for {target_value}")
                    break
                if status in ("invalid", "deactivated", "expired", "revoked"):
                    raise RuntimeError(f"HTTP-01 authorization failed ({status}): {json.dumps(poll_authz)}")
            else:
                raise RuntimeError("Timed out waiting for HTTP-01 validation")
        finally:
            if os.path.exists(token_path):
                os.unlink(token_path)

    leaf_key, csr_der = build_csr(target_type, target_value)
    log("INFO", f"Finalizing ACME order with {target_type.upper()} SAN CSR")
    fin_raw, _ = client.post(order["finalize"], payload={"csr": b64url(csr_der)})
    fin_order = json.loads(fin_raw.decode("utf-8"))

    for _ in range(30):
        status = fin_order.get("status")
        if status == "valid" and fin_order.get("certificate"):
            break
        if status == "invalid":
            raise RuntimeError(f"Order finalization invalid: {json.dumps(fin_order)}")
        time.sleep(2)
        poll_order_raw, _ = client.post(order_url, payload=None)
        fin_order = json.loads(poll_order_raw.decode("utf-8"))
    else:
        raise RuntimeError(f"Timed out waiting for certificate issuance: {json.dumps(fin_order)}")

    cert_pem, _ = client.post(
        fin_order["certificate"],
        payload=None,
        accept="application/pem-certificate-chain",
    )
    parsed_cert = x509.load_pem_x509_certificate(cert_pem)
    leaf_pem = leaf_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )

    write_atomic(privkey_path, leaf_pem, 0o600)
    write_atomic(fullchain_path, cert_pem, 0o644)

    log(
        "INFO",
        f"Issued SSL certificate for {target_value}! Issuer={parsed_cert.issuer.rfc4514_string()} | "
        f"Valid: {parsed_cert.not_valid_before_utc.isoformat()} -> {parsed_cert.not_valid_after_utc.isoformat()}",
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Issue/renew Let's Encrypt domain or IP SSL certificate")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--domain", help="Target DNS domain name (e.g. cdz.termique.top)")
    group.add_argument("--ip", help="Target public IPv4/IPv6 address")
    parser.add_argument("--webroot", default="/var/www/lameichezhu-tool", help="HTTP-01 webroot path")
    parser.add_argument("--cert-dir", default="/etc/ssl/lameichezhu", help="Output SSL certificate directory")
    parser.add_argument("--account-key", default="", help="Optional shared ACME account key path")
    parser.add_argument("--directory", default=LETSENCRYPT_DIRECTORY, help="ACME v2 directory URL")
    parser.add_argument("--profile", default=None, help="ACME certificate profile (defaults to '' for domain, 'shortlived' for IP)")
    parser.add_argument("--min-remaining-hours", type=float, default=None, help="Renew when remaining hours <= value")
    parser.add_argument("--force", action="store_true", help="Force issuance regardless of existing cert expiry")
    parser.add_argument("--reload-cmd", default="", help="Shell command to execute after new certificate is written")
    args = parser.parse_args()

    if args.ip:
        ipaddress.ip_address(args.ip)
        target_type = "ip"
        target_value = args.ip
        profile = "shortlived" if args.profile is None else args.profile
        min_hours = 72.0 if args.min_remaining_hours is None else args.min_remaining_hours
    else:
        domain = args.domain.strip().lower()
        if not DOMAIN_RE.match(domain):
            raise ValueError(f"Invalid domain name: {domain!r}")
        target_type = "dns"
        target_value = domain
        profile = "" if args.profile is None else args.profile
        min_hours = 720.0 if args.min_remaining_hours is None else args.min_remaining_hours

    account_key_path = args.account_key or os.path.join(args.cert_dir, "account.key")
    fullchain_path = os.path.join(args.cert_dir, "fullchain.pem")
    if not should_renew(fullchain_path, target_type, target_value, min_hours, args.force):
        log("INFO", f"Certificate for {target_value} does not need renewal yet; exiting cleanly")
        return 0

    issue_certificate(
        target_type=target_type,
        target_value=target_value,
        webroot=args.webroot,
        cert_dir=args.cert_dir,
        account_key_path=account_key_path,
        directory_url=args.directory,
        profile=profile,
    )

    if args.reload_cmd:
        log("INFO", f"Running reload command: {args.reload_cmd}")
        subprocess.run(args.reload_cmd, shell=True, check=True)

    return 0


if __name__ == "__main__":
    sys.exit(main())
