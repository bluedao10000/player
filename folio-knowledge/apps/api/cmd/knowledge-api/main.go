// Loopback developer entry point for the knowledge production workbench.
package main

import (
	"anime-agent/api/internal/repository/database"
	"anime-agent/api/internal/router"
	"context"
	"github.com/gin-gonic/gin"
	"log"
	"os"
)

func main() {
	db, err := database.Open(context.Background())
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()
	r := gin.New()
	r.Use(gin.Recovery())
	router.Register(r, db)
	host := os.Getenv("KNOWLEDGE_LISTEN")
	if host == "" {
		host = "127.0.0.1:4323"
	}
	if err = r.Run(host); err != nil {
		log.Fatal(err)
	}
}
