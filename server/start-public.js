const { spawn } = require("child_process");
const cloudflared = require("cloudflared");
require("dotenv").config();

const port = Number(process.env.PORT || 3000);

function startServer(){
    const child = spawn(process.execPath, ["server.js"], {
        cwd: __dirname,
        stdio: "inherit",
        env: { ...process.env, PORT: String(port) }
    });

    child.on("exit", (code) => {
        if(code !== 0){
            console.log(`LifeTracker server stopped with code ${code}.`);
        }
        process.exit(code || 0);
    });

    return child;
}

function startTunnel(){
    console.log(`Starting secure Cloudflare Tunnel on port ${port}...`);
    try {
        const tunnel = cloudflared.Tunnel.quick(`http://localhost:${port}`);
        
        tunnel.on("url", (url) => {
            console.log("\n================ LIFE TRACKER PUBLIC URL ================");
            console.log(url);
            console.log("Open this URL on your mobile phone's browser!");
            console.log("========================================================\n");
        });

        tunnel.on("error", (err) => {
            console.error("Tunnel error:", err.message || err);
        });

        tunnel.on("exit", (code) => {
            console.log(`Public tunnel exited with code ${code}.`);
            process.exit(code || 0);
        });
    } catch (error) {
        console.error("Could not start public tunnel:", error.message);
        process.exit(1);
    }
}

startServer();
setTimeout(() => {
    startTunnel();
}, 2000);

