import "dotenv/config";
import { app } from "./src/index";
import { prisma } from "./src/db";

let server: any;

// Start the server before all tests
beforeAll(async () => {
  return new Promise<void>((resolve, reject) => {
    server = app.listen(3000, () => {
      console.log("✓ Test server started on port 3000");
      // Note: Database connection will be tested through actual API calls
      resolve();
    });

    // Handle server errors
    server.on("error", (err: any) => {
      console.error("✗ Server failed to start:", err);
      reject(err);
    });

    // Set a timeout to fail if server doesn't start
    setTimeout(() => {
      reject(new Error("Server startup timeout"));
    }, 5000);
  });
});

// Close the server after all tests
afterAll(async () => {
  if (server) {
    return new Promise<void>((resolve, reject) => {
      server.close(async (err: any) => {
        if (err) {
          console.error("✗ Error closing server:", err);
          reject(err);
          return;
        }
        try {
          await prisma.$disconnect();
          console.log("✓ Test server and database closed");
          resolve();
        } catch (err) {
          console.error("✗ Error disconnecting database:", err);
          reject(err);
        }
      });
    });
  }
});
