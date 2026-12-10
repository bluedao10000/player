package reader

import (
	"encoding/hex"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"
	"golang.org/x/crypto/sha3"
)

const (
	BaseMainnet = 8453
	BaseSepolia = 84532
)

var evmAddress = regexp.MustCompile(`^0x[0-9a-fA-F]{40}$`)

func NormalizeWalletAddress(address string) string {
	if !evmAddress.MatchString(address) || strings.EqualFold(address, "0x"+strings.Repeat("0", 40)) {
		return ""
	}
	return strings.ToLower(address)
}

func keccak(data []byte) []byte {
	hash := sha3.NewLegacyKeccak256()
	_, _ = hash.Write(data)
	return hash.Sum(nil)
}

func checksumAddress(address string) string {
	value := []byte(address[2:])
	digest := hex.EncodeToString(keccak(value))
	for i, c := range value {
		if c >= 'a' && c <= 'f' && digest[i] >= '8' {
			value[i] -= 'a' - 'A'
		}
	}
	return "0x" + string(value)
}

func SIWEMessage(origin *url.URL, path, address, nonce string, chain int64, issued, expires time.Time, linking bool) string {
	statement := "Sign in to Folio Global."
	if linking {
		statement = "Link this wallet to your signed-in Folio Global reader account."
	}
	return fmt.Sprintf("%s wants you to sign in with your Ethereum account:\n%s\n\n%s\n\nURI: %s%s\nVersion: 1\nChain ID: %d\nNonce: %s\nIssued At: %s\nExpiration Time: %s",
		origin.Host, checksumAddress(address), statement, origin.String(), path, chain, nonce,
		issued.UTC().Format(time.RFC3339), expires.UTC().Format(time.RFC3339))
}

// VerifySIWE recovers an EOA from an EIP-191 personal signature over the exact
// server-generated EIP-4361 message. Contract wallets require separate EIP-1271 verification.
func VerifySIWE(message, address, signature string) bool {
	raw, ok := strings.CutPrefix(signature, "0x")
	if !ok || len(raw) != 130 || NormalizeWalletAddress(address) == "" {
		return false
	}
	encoded, err := hex.DecodeString(raw)
	if err != nil {
		return false
	}
	recovery := encoded[64]
	switch recovery {
	case 27, 28:
		recovery -= 27
	case 0, 1:
	default:
		return false
	}
	compact := make([]byte, 65)
	compact[0] = 27 + recovery
	copy(compact[1:], encoded[:64])
	payload := fmt.Sprintf("\x19Ethereum Signed Message:\n%d%s", len(message), message)
	public, _, err := ecdsa.RecoverCompact(compact, keccak([]byte(payload)))
	if err != nil {
		return false
	}
	digest := keccak(public.SerializeUncompressed()[1:])
	return strings.EqualFold(address, "0x"+hex.EncodeToString(digest[12:]))
}
