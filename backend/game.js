const W = 80;
const H = 24;

class DoomGame {
    constructor(socket) {
        this.socket = socket;
        this.active = true;
        this.reset();
        
        // Attach socket events
        socket.on('game_input', (data) => {
            if (data.type === 'keydown') {
                if (data.key === 'r') this.reset();
                else if (data.key === '1') this.p.weapon = 'chainsaw';
                else if (data.key === '2') this.p.weapon = 'shotgun';
                else this.keys[data.key] = true;
            }
            if (data.type === 'keyup') {
                this.keys[data.key] = false;
            }
        });

        socket.on('game_mouse', (data) => {
            const pCanvasX = this.p.x * 10;
            const pCanvasY = this.p.y * 20;
            const angle = Math.atan2(data.y - pCanvasY, data.x - pCanvasX);
            this.p.aimX = Math.cos(angle);
            this.p.aimY = Math.sin(angle);
            this.p.angle = angle;
        });

        socket.on('disconnect', () => {
            this.active = false;
        });

        // Start game loop
        this.loop = setInterval(() => this.tick(), 1000 / 25); // 25 FPS
    }

    reset() {
        this.p = { x: 40, y: 12, hp: 100, weapon: 'shotgun', score: 0, dirX: 0, dirY: -1, aimX: 1, aimY: 0, angle: 0 };
        this.bullets = [];
        this.enemies = [];
        this.particles = [];
        this.keys = { w: false, a: false, s: false, d: false, space: false };
        this.fireCooldown = 0;
        this.spawnTimer = 0;
        this.lastTime = Date.now();
    }


    tick() {
        if (!this.active) {
            clearInterval(this.loop);
            return;
        }

        const now = Date.now();
        const dt = (now - this.lastTime) / 1000;
        this.lastTime = now;

        this.update(dt);
        this.render();
    }

    update(dt) {
        if (this.p.hp <= 0) return; // Dead

        // Movement
        let dx = 0; let dy = 0;
        if (this.keys['w']) dy -= 1;
        if (this.keys['s']) dy += 1;
        if (this.keys['a']) dx -= 1;
        if (this.keys['d']) dx += 1;
        
        if (dx !== 0 || dy !== 0) {
            // Normalize movement
            let dist = Math.sqrt(dx*dx + dy*dy);
            dx /= dist; dy /= dist;
        }

        const speed = 15; // tiles per second
        if (dx !== 0) this.p.x += dx * speed * dt;
        if (dy !== 0) this.p.y += dy * speed * dt;

        // Clamp to map
        if (this.p.x < 1) this.p.x = 1;
        if (this.p.x >= W - 1) this.p.x = W - 2;
        if (this.p.y < 1) this.p.y = 1;
        if (this.p.y >= H - 1) this.p.y = H - 2;

        // Ensure aim vector exists
        if (this.p.aimX === undefined) { this.p.aimX = 1; this.p.aimY = 0; }
        
        // Pass aim vector to frontend for rendering gun
        this.p.dirX = this.p.aimX;
        this.p.dirY = this.p.aimY;

        // Shooting
        if (this.fireCooldown > 0) this.fireCooldown -= dt;
        if (this.keys['space'] && this.fireCooldown <= 0) {
            if (this.p.weapon === 'shotgun') {
                this.fireCooldown = 0.6; // slower fire rate
                // 5 bullets with spread
                for (let i = -2; i <= 2; i++) {
                    let spreadAngle = this.p.angle + (i * 0.1);
                    this.bullets.push({
                        x: this.p.x, y: this.p.y,
                        vx: Math.cos(spreadAngle) * 35, vy: Math.sin(spreadAngle) * 35
                    });
                }
            } else if (this.p.weapon === 'chainsaw') {
                this.fireCooldown = 0.1; // continuous melee
                // Add chainsaw effect particle in front of player
                this.particles.push({x: this.p.x + this.p.aimX*1.5, y: this.p.y + this.p.aimY*1.5, life: 0.2, color: '#f80'});
                
                // Damage enemies directly in front
                for (let e of this.enemies) {
                    let dx = e.x - this.p.x; let dy = e.y - this.p.y;
                    let dist = Math.sqrt(dx*dx + dy*dy);
                    if (dist < 2.5) {
                        let enemyAngle = Math.atan2(dy, dx);
                        let angleDiff = Math.abs(this.p.angle - enemyAngle);
                        if (angleDiff > Math.PI) angleDiff = 2 * Math.PI - angleDiff;
                        if (angleDiff < 1.0) { // roughly in front
                            e.hp -= 2;
                            this.particles.push({x: e.x, y: e.y, life: 0.5, color: '#f00'}); // Blood
                            if (e.hp <= 0) {
                                this.p.score += (e.type === 'Z' ? 10 : (e.type === 'I' ? 20 : 50));
                                e.dead = true;
                            }
                        }
                    }
                }
                // Clean up dead enemies immediately for chainsaw feel
                this.enemies = this.enemies.filter(e => !e.dead);
            }
        }

        // Bullets update
        for (let i = this.bullets.length - 1; i >= 0; i--) {
            let b = this.bullets[i];
            b.x += b.vx * dt;
            b.y += b.vy * dt;
            
            if (b.x < 0 || b.x >= W || b.y < 0 || b.y >= H) {
                this.bullets.splice(i, 1);
            }
        }

        // Spawning enemies
        this.spawnTimer -= dt;
        if (this.spawnTimer <= 0 && this.enemies.length < 60) {
            this.spawnTimer = Math.max(0.4, 1.5 - (this.p.score * 0.01)); // gets faster but capped at 0.4s
            // Spawn at edges
            let ex, ey;
            if (Math.random() > 0.5) {
                ex = Math.random() > 0.5 ? 1 : W - 2;
                ey = Math.random() * (H - 2) + 1;
            } else {
                ex = Math.random() * (W - 2) + 1;
                ey = Math.random() > 0.5 ? 1 : H - 2;
            }
            
            // Z = Zombie, I = Imp, C = Cacodemon
            const types = ['Z', 'I'];
            if (this.p.score > 50) types.push('C');
            const type = types[Math.floor(Math.random() * types.length)];
            
            let hp = type === 'Z' ? 1 : (type === 'I' ? 2 : 5);
            let speed = type === 'Z' ? 4 : (type === 'I' ? 7 : 3);
            
            this.enemies.push({ x: ex, y: ey, type, hp, speed });
        }

        // Enemies update
        for (let i = this.enemies.length - 1; i >= 0; i--) {
            let e = this.enemies[i];
            
            // Move towards player
            let ex = this.p.x - e.x;
            let ey = this.p.y - e.y;
            let dist = Math.sqrt(ex*ex + ey*ey);
            if (dist > 0) {
                e.x += (ex / dist) * e.speed * dt;
                e.y += (ey / dist) * e.speed * dt;
            }

            // Hit player?
            if (dist < 1.5) {
                this.p.hp -= 5;
                if (this.p.hp < 0) this.p.hp = 0;
            }

            // Bullet collision
            for (let j = this.bullets.length - 1; j >= 0; j--) {
                let b = this.bullets[j];
                let bx = b.x - e.x;
                let by = b.y - e.y;
                if (Math.sqrt(bx*bx + by*by) < 1.5) {
                    e.hp--;
                    this.bullets.splice(j, 1);
                    if (e.hp <= 0) break;
                }
            }

            if (e.hp <= 0) {
                this.p.score += (e.type === 'Z' ? 10 : (e.type === 'I' ? 20 : 50));
                this.enemies.splice(i, 1);
                // Add blood particle
                this.particles.push({x: e.x, y: e.y, life: 1.0, char: '%'});
            }
        }
        
        // Particles
        for (let i = this.particles.length - 1; i >= 0; i--) {
            this.particles[i].life -= dt;
            if (this.particles[i].life <= 0) this.particles.splice(i, 1);
        }
    }

    render() {
        this.socket.emit('game_state', {
            p: this.p,
            enemies: this.enemies,
            bullets: this.bullets,
            particles: this.particles
        });
    }
}

function initGameSocket(io) {
    io.on('connection', (socket) => {
        socket.on('start_game', () => {
            new DoomGame(socket);
        });
    });
}

module.exports = { initGameSocket };
