import { NestFactory } from "@nestjs/core";
import { ValidationPipe } from "@nestjs/common";
import { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module";
import { allowedOrigins } from "./security/security.config";

async function bootstrap() {
  // JSON bodies only, and small ones (see useBodyParser below).
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });
  app.useBodyParser("json", { limit: "10kb" });

  // The API is reached through a tunnel (ngrok / cloudflared) on this
  // machine: trust its X-Forwarded-For so rate limits see the real client.
  app.set("trust proxy", "loopback");
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    next();
  });

  // CORS: only FRONTEND_URL (comma separated) may call the API from a browser.
  // SecurityMiddleware also refuses other origins outright.
  const origins = allowedOrigins();
  app.enableCors({
    origin: origins,
    credentials: true,
    methods: ["GET", "POST"],
    allowedHeaders: ["Content-Type", "Authorization", "ngrok-skip-browser-warning"],
    maxAge: 600,
  });

  // Reject any field a route does not declare, and values of the wrong type.
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
      transform: true,
    }),
  );

  const port = process.env.PORT || 3000;
  // HOST=127.0.0.1 keeps the API reachable only through the tunnel.
  await app.listen(port, process.env.HOST || "0.0.0.0");
  console.log(`🚀 Backend server running on port ${port}`);
}
bootstrap();
