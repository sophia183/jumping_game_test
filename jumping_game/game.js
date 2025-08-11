(() => {
  'use strict';

  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');

  function resizeCanvas() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  window.addEventListener('resize', resizeCanvas);
  resizeCanvas();

  const wall = {
    margin: 24,
    width: 18,
    pattern: null,
    tileSize: 32,
  };

  function updateWallMetrics() {
    wall.margin = Math.max(16, Math.floor(canvas.width * 0.04));
    wall.width = Math.max(20, Math.floor(canvas.width * 0.035));
    wall.tileSize = 32;
    wall.pattern = createBrickPattern(wall.tileSize);
  }
  window.addEventListener('resize', updateWallMetrics);
  updateWallMetrics();

  const climber = {
    side: 'left',
    onPlatformIndex: null, // null = on wall, otherwise platform index
    x: 0,
    y: canvas.height - 80,
    speedY: 160,
    offsetFromWall: 18,
    jumping: false,
    jumpDuration: 0.35, // slowed down
    jumpElapsed: 0,
    fromX: 0,
    toX: 0,
    scale: 1.0,
  };

  function positionForSide(side) {
    if (side === 'left') {
      return wall.margin + wall.width + climber.offsetFromWall;
    }
    return canvas.width - wall.margin - wall.width - climber.offsetFromWall;
  }

  function positionForAttachment() {
    if (climber.onPlatformIndex == null) {
      return positionForSide(climber.side);
    }
    const p = platforms[climber.onPlatformIndex];
    if (!p) {
      climber.onPlatformIndex = null;
      return positionForSide(climber.side);
    }
    if (climber.side === 'left') {
      return p.x + p.size / 2 + climber.offsetFromWall;
    }
    return p.x - p.size / 2 - climber.offsetFromWall;
  }

  const platforms = [];

  climber.x = positionForAttachment();

  let cameraY = 0;
  let lastTimeSeconds = 0;
  let paused = false;
  let elapsedSeconds = 0;

  // Gameplay state: obstacles and health
  const obstacles = []; // flying monsters between walls
  const wallMonsters = []; // monsters attached to walls
  const explosions = []; // boom effects
  const jumpTrail = []; // positions during jump for light/swoosh effect
  let lowestGeneratedWorldY = 0; // the smallest y (highest up) we have generated so far
  let lives = 3;
  let invulnerableUntil = 0;
  let hitFlashUntil = 0;
  let gameOver = false;
  let knockbackUntil = 0;
  let knockbackDir = 0;
  let falling = false; // triggered when the attached platform disappears

  // Scoring
  let startYWorld = 0;
  let minYWorld = 0;
  let scoreMeters = 0;

  const monsterPalettes = [
    { body: '#f44336', wing: '#b71c1c' }, // red
    { body: '#ffca28', wing: '#c49000' }, // yellow
    { body: '#4caf50', wing: '#2e7d32' }, // green
    { body: '#4b2a82', wing: '#3a2166' }, // purple (existing)
  ];

  // Tuning knobs
  const FLYER_SPAWN_CHANCE = 0.5; // reduce flying monsters by ~half
  const PLATFORM_SPAWN_CHANCE = 0.95; // almost always spawn a platform per segment

  function easeOutQuad(t) {
    return t * (2 - t);
  }

  function resetGame() {
    cameraY = 0;
    climber.side = 'left';
    climber.onPlatformIndex = null;
    climber.x = positionForAttachment();
    climber.y = canvas.height - 80;
    climber.jumping = false;
    climber.jumpElapsed = 0;
    elapsedSeconds = 0;
    obstacles.length = 0;
    wallMonsters.length = 0;
    explosions.length = 0;
    jumpTrail.length = 0;
    lowestGeneratedWorldY = cameraY; // will be extended upward during update
    lives = 3;
    invulnerableUntil = 0;
    hitFlashUntil = 0;
    gameOver = false;
    knockbackUntil = 0;
    knockbackDir = 0;
    falling = false;

    // Reset scoring
    startYWorld = climber.y;
    minYWorld = climber.y;
    scoreMeters = 0;
  }

  document.addEventListener('keydown', (e) => {
    const wantLeft = e.code === 'ArrowLeft' || e.key === 'a' || e.key === 'A';
    const wantRight = e.code === 'ArrowRight' || e.key === 'd' || e.key === 'D';
    if (wantLeft || wantRight) {
      e.preventDefault();
      if (!climber.jumping && !gameOver) {
        const newSide = wantLeft ? 'left' : 'right';
        if (climber.side !== newSide || climber.onPlatformIndex != null) {
          climber.jumping = true;
          climber.jumpElapsed = 0;
          climber.fromX = climber.x;
          climber.side = newSide;
          climber.onPlatformIndex = null; // jumping targets a wall by default
          climber.toX = positionForAttachment();
        }
      }
    } else if (e.key === 'r' || e.key === 'R') {
      resetGame();
    } else if (e.key === 'p' || e.key === 'P') {
      paused = !paused;
    }
  });

  function update(deltaSeconds) {
    if (paused) return;

    // Vertical motion: climb or fall
    if (falling) {
      climber.y += 300 * deltaSeconds; // fall speed
    } else if (!gameOver) {
      climber.y -= climber.speedY * deltaSeconds;
    }
    elapsedSeconds += deltaSeconds;

    // If attached to a platform, you can only climb within its vertical bounds.
    // Crossing its top/bottom without jumping causes a fall (until a new jump is made).
    if (!climber.jumping && climber.onPlatformIndex != null) {
      const p = platforms[climber.onPlatformIndex];
      if (!p) {
        // Platform vanished; fall
        climber.onPlatformIndex = null;
        triggerFall();
      } else {
        const top = p.y - p.size / 2;
        const bottom = p.y + p.size / 2;
        const margin = 1; // small tolerance
        if (climber.y < top - margin || climber.y > bottom + margin) {
          // Left platform bounds without a jump
          climber.onPlatformIndex = null;
          triggerFall();
        }
      }
    }

    // Update score by highest world position reached (lowest y)
    if (climber.y < minYWorld) {
      minYWorld = climber.y;
      const climbedPx = startYWorld - minYWorld;
      scoreMeters = Math.max(scoreMeters, Math.floor(climbedPx / 10));
    }

    // Camera follows once the climber is too close to the top
    const targetScreenY = canvas.height * 0.6; // keep climber at ~60% height
    if (climber.y - cameraY < targetScreenY) {
      cameraY = climber.y - targetScreenY;
    }
    // If falling, allow camera to lag (so ninja exits bottom and ends game)
    if (falling) {
      const minCam = climber.y - canvas.height * 0.4;
      if (cameraY < minCam) cameraY = minCam;
    }

    // Horizontal jump tween with interception of platforms
    if (climber.jumping) {
      const prevX = climber.x;
      climber.jumpElapsed += deltaSeconds;
      const t = Math.min(1, climber.jumpElapsed / climber.jumpDuration);
      const eased = easeOutQuad(t);
      climber.x = climber.fromX + (climber.toX - climber.fromX) * eased;
      const dirX = Math.sign(climber.toX - climber.fromX) || 1;
      // Try to latch onto a platform if crossing its edge at similar height
      for (let i = 0; i < platforms.length; i += 1) {
        const p = platforms[i];
        const top = p.y - p.size / 2 - 8;
        const bottom = p.y + p.size / 2 + 8;
        if (climber.y >= top && climber.y <= bottom) {
          if (dirX < 0) {
            const edgeX = p.x + p.size / 2 + climber.offsetFromWall;
            if (prevX > edgeX && climber.x <= edgeX) {
              climber.x = edgeX;
              climber.jumping = false;
              climber.onPlatformIndex = i;
              climber.side = 'left';
              falling = false;
              break;
            }
          } else {
            const edgeX = p.x - p.size / 2 - climber.offsetFromWall;
            if (prevX < edgeX && climber.x >= edgeX) {
              climber.x = edgeX;
              climber.jumping = false;
              climber.onPlatformIndex = i;
              climber.side = 'right';
              falling = false;
              break;
            }
          }
        }
      }
      // Capture jump trail
      jumpTrail.push({ x: climber.x, y: climber.y, life: 0.35, alpha: 0.25 });
      if (jumpTrail.length > 40) jumpTrail.shift();
      if (t >= 1) {
        climber.jumping = false;
      }
    } else {
      // Snap to current attachment and enforce lateral lock on platforms
      if (climber.onPlatformIndex != null && !platforms[climber.onPlatformIndex]) {
        climber.onPlatformIndex = null;
        triggerFall();
      }
      // Lock X to edge of current surface
      climber.x = positionForAttachment();
    }

    // Spawn obstacles upward ahead of camera
    const generateAhead = 3400; // extend generation further so platforms appear earlier
    while (lowestGeneratedWorldY > cameraY - generateAhead) {
      const gapLeft = wall.margin + wall.width + 16;
      const gapRight = canvas.width - wall.margin - wall.width - 16;
      const y = lowestGeneratedWorldY - (120 + Math.random() * 180); // slightly closer spacing
      const r = 10 + Math.random() * 6;
      const x = gapLeft + Math.random() * (gapRight - gapLeft);
      const speed = 40 + Math.random() * 60;
      const dir = Math.random() < 0.5 ? -1 : 1;
      const palette = monsterPalettes[Math.floor(Math.random() * monsterPalettes.length)];
      if (Math.random() < FLYER_SPAWN_CHANCE) {
        obstacles.push({ type: 'fly', x, y, r, vx: speed * dir, minX: gapLeft, maxX: gapRight, palette });
      }

      // Chance to spawn wall monsters on both walls
      const spawnLeft = Math.random() < 0.7;
      const spawnRight = Math.random() < 0.7;
      const wr = 11 + Math.random() * 5;
      const phase = Math.random() * Math.PI * 2;
      const wPalette = monsterPalettes[Math.floor(Math.random() * monsterPalettes.length)];
      if (spawnLeft) {
        wallMonsters.push({ type: 'wall', side: 'left', y: y - Math.random() * 100, r: wr, phase, palette: wPalette });
      }
      if (spawnRight) {
        wallMonsters.push({ type: 'wall', side: 'right', y: y - Math.random() * 100, r: wr, phase, palette: wPalette });
      }
      // Spawn a moving platform (brick square)
      if (Math.random() < PLATFORM_SPAWN_CHANCE) {
        const gapWidth = gapRight - gapLeft;
        const maxSize = Math.max(60, Math.min(160, Math.floor(gapWidth * 0.7)));
        const size = Math.max(60, Math.floor(70 + Math.random() * (maxSize - 70)));
        const minX = gapLeft + size / 2;
        const maxX = gapRight - size / 2;
        const px = minX + Math.random() * (maxX - minX);
        const pvx = (Math.random() < 0.5 ? -1 : 1) * (20 + Math.random() * 40);
        platforms.push({ x: px, y: y - 60 - Math.random() * 140, size, vx: pvx, minX, maxX });
      }
      lowestGeneratedWorldY = y;
    }

    // Update obstacles
    for (const o of obstacles) {
      if (!gameOver) {
        o.x += o.vx * deltaSeconds;
        if (o.x - o.r < o.minX) {
          o.x = o.minX + o.r;
          o.vx *= -1;
        } else if (o.x + o.r > o.maxX) {
          o.x = o.maxX - o.r;
          o.vx *= -1;
        }
      }
    }

    // Update wall monsters (vertical bobbing near the wall)
    for (const w of wallMonsters) {
      const baseY = w.y;
      const bob = Math.sin(elapsedSeconds * 1.2 + w.phase) * 22;
      w.drawY = baseY + bob;
    }

    // Update platforms horizontal motion
    for (const p of platforms) {
      if (!gameOver) {
        p.x += p.vx * deltaSeconds;
        if (p.x - p.size / 2 < p.minX) {
          p.x = p.minX + p.size / 2;
          p.vx *= -1;
        } else if (p.x + p.size / 2 > p.maxX) {
          p.x = p.maxX - p.size / 2;
          p.vx *= -1;
        }
      }
    }

    // Remove obstacles far below the camera
    for (let i = obstacles.length - 1; i >= 0; i -= 1) {
      if (obstacles[i].y > cameraY + canvas.height + 400) {
        obstacles.splice(i, 1);
      }
    }
    for (let i = wallMonsters.length - 1; i >= 0; i -= 1) {
      if ((wallMonsters[i].drawY ?? wallMonsters[i].y) > cameraY + canvas.height + 400) {
        wallMonsters.splice(i, 1);
      }
    }
    for (let i = platforms.length - 1; i >= 0; i -= 1) {
      const p = platforms[i];
      const belowBottom = p.y - p.size / 2 > cameraY + canvas.height + 200;
      if (belowBottom) {
        if (climber.onPlatformIndex === i) {
          triggerFall();
          climber.onPlatformIndex = null;
        }
        platforms.splice(i, 1);
        if (climber.onPlatformIndex != null && climber.onPlatformIndex > i) {
          climber.onPlatformIndex -= 1;
        }
      }
    }

    // Update explosions
    for (let i = explosions.length - 1; i >= 0; i -= 1) {
      const ex = explosions[i];
      ex.t += deltaSeconds;
      for (const p of ex.particles) {
        p.vy += 60 * deltaSeconds; // gravity
        p.x += p.vx * deltaSeconds;
        p.y += p.vy * deltaSeconds;
        p.life -= deltaSeconds;
      }
      if (ex.t >= ex.duration || ex.particles.every((p) => p.life <= 0)) {
        explosions.splice(i, 1);
      }
    }

    // Collisions
    if (!gameOver && elapsedSeconds > invulnerableUntil) {
      const ninjaR = 14;
      let collided = false;
      // Flyers
      for (const o of obstacles) {
        const dx = climber.x - o.x;
        const dy = climber.y - o.y;
        const rr = (ninjaR + o.r) * (ninjaR + o.r);
        if (dx * dx + dy * dy <= rr) {
          collided = true;
          // Simple ball-like 1D separation along x (since flyers move horizontally)
          const dist = Math.max(0.0001, Math.hypot(dx, dy));
          const overlap = ninjaR + o.r - dist;
          const nx = dx / dist;
          const push = overlap * 0.5;
          climber.x += nx * push;
          o.x -= nx * push;
          // Bounce monster away horizontally
          const speed = Math.max(40, Math.abs(o.vx));
          o.vx = Math.sign(-nx) * speed;
          spawnExplosion((climber.x + o.x) / 2, (climber.y + o.y) / 2, o.palette);
          break;
        }
      }
      // Wall monsters
      if (!collided) {
        for (const w of wallMonsters) {
          const wy = w.drawY ?? w.y;
          const wx = w.side === 'left'
            ? wall.margin + wall.width + w.r * 0.45
            : canvas.width - wall.margin - wall.width - w.r * 0.45;
          const dx = climber.x - wx;
          const dy = climber.y - wy;
          const rr = (ninjaR + w.r) * (ninjaR + w.r);
          if (dx * dx + dy * dy <= rr) {
            collided = true;
            const dist = Math.max(0.0001, Math.hypot(dx, dy));
            const overlap = ninjaR + w.r - dist;
            const nx = dx / dist;
            const push = overlap; // push ninja outward fully (wall monster is anchored)
            climber.x += nx * push;
            w.phase += Math.PI; // flip bobbing to simulate recoil
            spawnExplosion((climber.x + wx) / 2, (climber.y + wy) / 2, w.palette);
            break;
          }
        }
      }
      if (collided) {
        lives -= 1;
        invulnerableUntil = elapsedSeconds + 1.2;
        hitFlashUntil = elapsedSeconds + 0.25;
        knockbackUntil = elapsedSeconds + 0.15;
        knockbackDir = climber.side === 'left' ? -1 : 1; // push away from wall
        if (lives <= 0) {
          gameOver = true;
        }
      }
    }

    // Fade jump trail
    for (let i = jumpTrail.length - 1; i >= 0; i -= 1) {
      jumpTrail[i].life -= deltaSeconds;
      jumpTrail[i].alpha *= 0.94;
      if (jumpTrail[i].life <= 0 || jumpTrail[i].alpha < 0.02) {
        jumpTrail.splice(i, 1);
      }
    }
  }

  function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Decorative outer border to match the mock
    ctx.strokeStyle = '#8b5a2b';
    ctx.lineWidth = 6;
    ctx.strokeRect(8, 8, canvas.width - 16, canvas.height - 16);

    // Draw walls with textured bricks and infinite vertical extent
    const leftX = wall.margin;
    const rightX = canvas.width - wall.margin - wall.width;
    drawInfiniteWall(leftX, wall.width);
    drawInfiniteWall(rightX, wall.width);

    // Draw jump trail behind ninja while jumping
    for (const tr of jumpTrail) {
      const sy = tr.y - cameraY;
      ctx.save();
      ctx.globalAlpha = tr.alpha;
      ctx.fillStyle = '#ffd54f';
      ctx.beginPath();
      ctx.arc(tr.x, sy, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Draw climber (animated ninja)
    const screenY = climber.y - cameraY;
    let kbOffset = 0;
    if (elapsedSeconds < knockbackUntil) {
      const k = (knockbackUntil - elapsedSeconds) / 0.15;
      kbOffset = knockbackDir * 6 * Math.max(0, Math.min(1, k));
    }
    drawNinjaClimber(climber.x + kbOffset, screenY, climber.side, elapsedSeconds, climber.scale);

    // Draw obstacles (flying)
    for (const o of obstacles) {
      const sy = o.y - cameraY;
      drawMonsterFlyer(o.x, sy, o.r, o.palette);
    }
    // Draw wall monsters at the wall edges
    for (const w of wallMonsters) {
      const sy = (w.drawY ?? w.y) - cameraY;
      const sx = w.side === 'left'
        ? wall.margin + wall.width + w.r * 0.45
        : canvas.width - wall.margin - wall.width - w.r * 0.45;
      drawMonsterCrawler(sx, sy, w.r, w.palette, w.side);
    }

    // Draw platforms (brick squares)
    for (const p of platforms) {
      drawPlatform(p);
    }

    // Draw explosions
    for (const ex of explosions) {
      drawExplosion(ex);
    }

    // HUD
    drawHUD();

    // Hit flash overlay
    if (elapsedSeconds < hitFlashUntil) {
      ctx.fillStyle = 'rgba(220, 0, 0, 0.12)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    // Game over overlay
    if (gameOver) {
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 36px system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(falling ? 'You fell!' : 'Game Over', canvas.width / 2, canvas.height / 2 - 18);
      ctx.font = '18px system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif';
      ctx.fillText(`Distance: ${scoreMeters} m`, canvas.width / 2, canvas.height / 2 + 8);
      ctx.fillText('Press R to restart', canvas.width / 2, canvas.height / 2 + 34);
      ctx.textAlign = 'start';
    }
  }

  function drawInfiniteWall(x, width) {
    if (!wall.pattern) {
      wall.pattern = createBrickPattern(wall.tileSize);
    }
    const INFINITE_EXTENT = 200000;
    const startY = -cameraY - INFINITE_EXTENT * 0.5;
    const height = INFINITE_EXTENT;

    ctx.save();
    ctx.fillStyle = wall.pattern;
    ctx.fillRect(x, startY, width, height);
    // Add a darker edge to suggest depth
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(x + width - 3, startY, 3, height);
    ctx.restore();
  }

  function createBrickPattern(tile) {
    const off = document.createElement('canvas');
    off.width = tile;
    off.height = tile;
    const octx = off.getContext('2d');

    const base = '#c96f2d';
    const dark = '#8a441c';
    const light = '#f3a14f';
    const mortar = '#f0e0cf';

    // Background mortar
    octx.fillStyle = mortar;
    octx.fillRect(0, 0, tile, tile);

    // Brick layout (2 rows x 2 columns, offset)
    const brickW = Math.floor(tile * 0.48);
    const brickH = Math.floor(tile * 0.38);
    const gap = Math.max(2, Math.floor(tile * 0.04));

    function drawBrick(bx, by) {
      octx.fillStyle = base;
      octx.fillRect(bx, by, brickW, brickH);
      // Inner shading
      octx.fillStyle = light;
      octx.fillRect(bx + 2, by + 2, brickW - 4, Math.floor(brickH * 0.25));
      octx.fillStyle = dark;
      octx.fillRect(bx + 2, by + brickH - Math.floor(brickH * 0.25) - 2, brickW - 4, Math.floor(brickH * 0.25));
      // Outline
      octx.strokeStyle = dark;
      octx.lineWidth = 2;
      octx.strokeRect(bx + 1, by + 1, brickW - 2, brickH - 2);
    }

    const row1Y = gap;
    const row2Y = brickH + gap * 2;

    drawBrick(gap, row1Y);
    drawBrick(brickW + gap * 2, row1Y);
    // offset second row
    drawBrick(Math.floor(brickW * 0.5) + gap, row2Y);
    drawBrick(Math.floor(brickW * 1.5) + gap * 2, row2Y);

    return ctx.createPattern(off, 'repeat');
  }

  function drawMonsterFlyer(x, y, r, palette) {
    const flap = Math.sin(elapsedSeconds * 8 + x * 0.01) * 0.5 + 0.5; // 0..1
    ctx.save();
    ctx.translate(x, y);

    // Shadow
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    ctx.beginPath();
    ctx.ellipse(0, r + 6, r * 0.9, r * 0.4, 0, 0, Math.PI * 2);
    ctx.fill();

    // Body
    ctx.fillStyle = palette.body;
    ctx.strokeStyle = palette.wing;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Eyes
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(-r * 0.35, -r * 0.15, r * 0.28, 0, Math.PI * 2);
    ctx.arc(r * 0.35, -r * 0.15, r * 0.28, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#111';
    ctx.beginPath();
    ctx.arc(-r * 0.35 + r * 0.1, -r * 0.15, r * 0.12, 0, Math.PI * 2);
    ctx.arc(r * 0.35 + r * 0.1, -r * 0.15, r * 0.12, 0, Math.PI * 2);
    ctx.fill();

    // Wings
    const wingSpan = r * (1.2 + 0.6 * flap);
    ctx.fillStyle = palette.wing;
    ctx.beginPath();
    ctx.moveTo(-r * 0.2, -r * 0.2);
    ctx.lineTo(-wingSpan, -r * 0.6);
    ctx.lineTo(-wingSpan * 0.6, -r * 0.1);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(r * 0.2, -r * 0.2);
    ctx.lineTo(wingSpan, -r * 0.6);
    ctx.lineTo(wingSpan * 0.6, -r * 0.1);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  function drawMonsterCrawler(x, y, r, palette, side) {
    ctx.save();
    ctx.translate(x, y);
    // Little bug stuck to the wall
    ctx.fillStyle = palette.body;
    ctx.strokeStyle = palette.wing;
    ctx.lineWidth = 2;
    // Body oval
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 0.9, r * 0.7, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // Legs gripping wall
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 2.5;
    const dir = side === 'left' ? 1 : -1;
    for (let i = -1; i <= 1; i += 1) {
      ctx.beginPath();
      ctx.moveTo(0, i * r * 0.35);
      ctx.lineTo(dir * (r * 0.9), i * r * 0.45);
      ctx.stroke();
    }
    // Eyes
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(-r * 0.2, -r * 0.1, r * 0.2, 0, Math.PI * 2);
    ctx.arc(r * 0.2, -r * 0.1, r * 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#111';
    ctx.beginPath();
    ctx.arc(-r * 0.1, -r * 0.1, r * 0.08, 0, Math.PI * 2);
    ctx.arc(r * 0.1, -r * 0.1, r * 0.08, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function spawnExplosion(x, y, palette) {
    const count = 16 + Math.floor(Math.random() * 12);
    const duration = 0.6;
    const particles = [];
    for (let i = 0; i < count; i += 1) {
      const ang = Math.random() * Math.PI * 2;
      const speed = 80 + Math.random() * 180;
      particles.push({
        x,
        y,
        vx: Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed,
        life: 0.35 + Math.random() * 0.35,
        color: i % 2 === 0 ? palette.body : palette.wing,
        size: 2 + Math.random() * 3,
      });
    }
    explosions.push({ x, y, t: 0, duration, particles });
  }

  function drawExplosion(ex) {
    for (const p of ex.particles) {
      if (p.life <= 0) continue;
      const alpha = Math.max(0, Math.min(1, p.life / 0.6));
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y - cameraY, p.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    // Optional comic text
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - ex.t / ex.duration);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 3;
    ctx.font = 'bold 18px system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.strokeText('BOOM', ex.x, ex.y - cameraY - 10);
    ctx.fillText('BOOM', ex.x, ex.y - cameraY - 10);
    ctx.textAlign = 'start';
    ctx.restore();
  }
  function drawHUD() {
    const padding = 16;
    let x = padding;
    const y = padding;
    for (let i = 0; i < 3; i += 1) {
      const filled = i < lives;
      drawHeart(x, y, 12, filled ? '#e53935' : '#a9a9a9');
      x += 28;
    }
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.font = '16px system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif';
    ctx.fillText('Left/Right: jump • R: reset • P: pause', padding, y + 40);
    if (falling && !gameOver) {
      ctx.fillStyle = '#d32f2f';
      ctx.font = 'bold 16px system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif';
      ctx.fillText('Falling!', padding, y + 62);
    }

    // Score at top-right (distance climbed)
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(0,0,0,0.8)';
    ctx.font = 'bold 18px system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif';
    ctx.fillText(`${scoreMeters} m`, canvas.width - padding, y + 6);
    ctx.textAlign = 'start';
  }

  function drawHeart(x, y, size, color) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = color;
    ctx.beginPath();
    const s = size / 16;
    ctx.moveTo(0, 6 * s);
    ctx.bezierCurveTo(0, 2 * s, 4 * s, 0, 8 * s, 3.5 * s);
    ctx.bezierCurveTo(12 * s, 0, 16 * s, 2 * s, 16 * s, 6 * s);
    ctx.bezierCurveTo(16 * s, 10 * s, 12 * s, 13 * s, 8 * s, 16 * s);
    ctx.bezierCurveTo(4 * s, 13 * s, 0, 10 * s, 0, 6 * s);
    ctx.fill();
    ctx.restore();
  }

  function drawPlatform(p) {
    const sx = p.x;
    const sy = p.y - cameraY;
    ctx.save();
    ctx.translate(sx, sy);
    ctx.fillStyle = wall.pattern;
    ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size);
    ctx.strokeStyle = '#7a4a21';
    ctx.lineWidth = 3;
    ctx.strokeRect(-p.size / 2, -p.size / 2, p.size, p.size);
    // top highlight
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(-p.size / 2, -p.size / 2, p.size, 6);
    ctx.restore();
  }

  function drawNinjaClimber(x, y, side, t, scale) {
    const bodyHeight = 42 * scale;
    const headRadius = 12 * scale;
    const torsoLength = 22 * scale;
    const shoulderToElbow = 14 * scale;
    const elbowToHand = 14 * scale;
    const hipToKnee = 14 * scale;
    const kneeToFoot = 14 * scale;
    const reachOffsetX = climber.offsetFromWall + 12 * scale;

    // Climbing cycle
    const cycleDuration = falling ? 0.3 : 0.9; // faster flail while falling
    const cyclePhase = (t % cycleDuration) / cycleDuration; // 0..1
    const swing = Math.sin(cyclePhase * Math.PI * 2);
    const counterSwing = Math.sin((cyclePhase + 0.5) * Math.PI * 2);

    // Mirror for right side so the ninja always FACES the wall
    // In local coordinates, the wall is to the LEFT (negative X). For right side we mirror.
    const direction = side === 'left' ? 1 : -1;

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(direction, 1);

    // Torso anchor
    const torsoTopY = -bodyHeight * 0.5 + headRadius * 0.4;
    const torsoBottomY = torsoTopY + torsoLength;

    // Arms reaching to wall
    const shoulderX = 0;
    const shoulderY = torsoTopY + 2 * scale;
    const handBaseX = -reachOffsetX; // toward wall (left in local space)

    const leftArmRaise = 0.6 + 0.4 * swing;
    const rightArmRaise = 0.6 + 0.4 * (-swing);

    const leftHandY = shoulderY - leftArmRaise * 22 * scale;
    const rightHandY = shoulderY - rightArmRaise * 22 * scale;

    // Legs stepping
    const hipX = 0;
    const hipY = torsoBottomY;
    const leftFootLift = 0.4 + 0.3 * counterSwing;
    const rightFootLift = 0.4 + 0.3 * (-counterSwing);
    const leftFootY = hipY + leftFootLift * 24 * scale;
    const rightFootY = hipY + rightFootLift * 24 * scale;

    // Body tilt a bit toward the wall
    const tilt = side === 'left' ? -0.06 : 0.06;
    ctx.rotate(tilt);

    // Draw arms
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 4 * scale;
    drawLimb(shoulderX, shoulderY, handBaseX, leftHandY);
    drawLimb(shoulderX, shoulderY + 2 * scale, handBaseX, rightHandY);

    // Draw legs
    ctx.lineWidth = 5 * scale;
    drawLimb(hipX, hipY, handBaseX + 6 * scale, leftFootY);
    drawLimb(hipX, hipY + 2 * scale, handBaseX + 6 * scale, rightFootY);

    // Torso
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 6 * scale;
    drawLimb(0, torsoTopY, 0, torsoBottomY);

    // Head
    ctx.fillStyle = '#111';
    ctx.beginPath();
    ctx.arc(0, torsoTopY - headRadius, headRadius, 0, Math.PI * 2);
    ctx.fill();

    // Eye mask (white band)
    const bandH = 6 * scale;
    ctx.fillStyle = '#fff';
    ctx.fillRect(-headRadius * 0.8, torsoTopY - headRadius - bandH * 0.5, headRadius * 1.6, bandH);
    // Eyes
    ctx.fillStyle = '#111';
    const eyeOffsetY = torsoTopY - headRadius - bandH * 0.1;
    ctx.beginPath();
    ctx.arc(-headRadius * 0.35, eyeOffsetY, 1.4 * scale, 0, Math.PI * 2);
    ctx.arc(headRadius * 0.35, eyeOffsetY, 1.4 * scale, 0, Math.PI * 2);
    ctx.fill();

    // Red headband with fluttering tail
    ctx.fillStyle = '#d21f3c';
    ctx.fillRect(-headRadius * 0.9, torsoTopY - headRadius - bandH - 1 * scale, headRadius * 1.8, 3 * scale);
    const tailSwing = Math.sin(t * 6) * 4 * scale;
    ctx.beginPath();
    ctx.moveTo(headRadius * 0.9, torsoTopY - headRadius - bandH);
    ctx.lineTo(headRadius * 0.9 + 12 * scale, torsoTopY - headRadius - bandH - 2 * scale + tailSwing);
    ctx.lineTo(headRadius * 0.9 + 6 * scale, torsoTopY - headRadius - bandH + 4 * scale + tailSwing);
    ctx.closePath();
    ctx.fill();

    // Hands and feet pads
    ctx.fillStyle = '#333';
    drawCircle(handBaseX, leftHandY, 3 * scale);
    drawCircle(handBaseX, rightHandY, 3 * scale);
    drawCircle(handBaseX + 6 * scale, leftFootY, 3.4 * scale);
    drawCircle(handBaseX + 6 * scale, rightFootY, 3.4 * scale);

    ctx.restore();
  }

  function drawLimb(x1, y1, x2, y2) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  function drawCircle(x, y, r) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  function triggerFall() {
    if (!falling) {
      falling = true;
      lives = 0; // drop blood to zero immediately
      gameOver = true; // show overlay immediately upon falling
      invulnerableUntil = elapsedSeconds + 9999; // disable damage while falling
    }
  }

  function loop(timestampMs) {
    const nowSeconds = timestampMs / 1000;
    const deltaSeconds = Math.min(0.032, nowSeconds - (lastTimeSeconds || nowSeconds));
    lastTimeSeconds = nowSeconds;
    update(deltaSeconds);
    draw();
    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);
})();


