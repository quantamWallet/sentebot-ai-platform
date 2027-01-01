
"use strict";

const http = require("http");

const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Access-Control-Allow-Origin", "*");

  if (req.url === "/health" && req.method === "GET") {
    res.writeHead(200);
    res.end(JSON.stringify({
      success: true,
      service: "SenteBot AI Backend",
      status: "online",
      message: "Backend server is running successfully."
    }));
    return;
  }

  res.writeHead(404);
  res.end(JSON.stringify({
    success: false,
    message: "Endpoint not found."
  }));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`SenteBot AI backend running on port ${PORT}`);
});
