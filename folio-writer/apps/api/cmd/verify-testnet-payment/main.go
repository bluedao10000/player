// Verify a supplied Base Sepolia transaction against an operator's quote.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"log"
	"os"
	"time"

	"anime-agent/api/internal/service/payment"
)

func run() error {
	flags := flag.NewFlagSet("verify-testnet-payment", flag.ContinueOnError)
	hash := flags.String("tx", "", "transaction hash")
	payer := flags.String("payer", "", "payer wallet address")
	units := flags.String("units", "", "quoted USDC amount in six-decimal token units")
	created := flags.String("created", "", "quote creation time in RFC3339")
	expires := flags.String("expires", "", "quote expiration time in RFC3339")
	confirmations := flags.Uint64("confirmations", 0, "required confirmations, including the receipt block")
	if err := flags.Parse(os.Args[1:]); err != nil {
		return err
	}
	createdAt, err := time.Parse(time.RFC3339, *created)
	if err != nil {
		return errors.New("created must be RFC3339")
	}
	expiresAt, err := time.Parse(time.RFC3339, *expires)
	if err != nil {
		return errors.New("expires must be RFC3339")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	result, err := payment.Observe(ctx, os.Getenv("WALLET_RPC_URL"), *hash, payment.Quote{
		Payer: *payer, Treasury: os.Getenv("TREASURY_ADDRESS"), Amount: *units,
		CreatedAt: createdAt, ExpiresAt: expiresAt, Confirmations: *confirmations,
	})
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(result)
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
