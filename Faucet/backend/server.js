// backend/server.js
import express from 'express';
import cors from 'cors';
import { ethers } from 'ethers';
import { createClient } from 'redis';
import rateLimit from 'express-rate-limit';
import dotenv from 'dotenv';
import fetch from 'node-fetch';
import TelegramBot from 'node-telegram-bot-api';
import svgCaptcha from 'svg-captcha';
import crypto from 'crypto';

dotenv.config();

const app = express();
app.set('trust proxy', ['loopback', '127.0.0.1', '::1']);
const port = process.env.PORT || 3001;

// Redis client for storing IP addresses and claim times
const redis = createClient({
  url: process.env.REDIS_URL || 'redis://localhost:6379'
});

redis.on('error', (err) => console.log('Redis Client Error', err));
await redis.connect();

// Middleware
app.use(cors({
  origin: ['http://209.97.138.15:3000', 'http://localhost:3000', 'https://faucet.iopn.tech']
}));
app.use(express.json());

// Get real IP address considering proxies
const getIpAddress = (req) => {
  return req.headers['x-forwarded-for']?.split(',')[0] || 
         req.headers['x-real-ip'] || 
         req.connection.remoteAddress;
};

// Rate limiter for general API protection
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100 // limit each IP to 100 requests per windowMs
});

// Initialize Web3 provider
const provider = new ethers.JsonRpcProvider(process.env.RPC_URL);

// Initialize multiple wallets
const wallets = [
  new ethers.Wallet(process.env.FAUCET_PRIVATE_KEY || process.env.FAUCET_PRIVATE_KEY_1, provider),
  process.env.FAUCET_PRIVATE_KEY_2 ? new ethers.Wallet(process.env.FAUCET_PRIVATE_KEY_2, provider) : null,
  process.env.FAUCET_PRIVATE_KEY_3 ? new ethers.Wallet(process.env.FAUCET_PRIVATE_KEY_3, provider) : null,
  process.env.FAUCET_PRIVATE_KEY_4 ? new ethers.Wallet(process.env.FAUCET_PRIVATE_KEY_4, provider) : null
].filter(w => w !== null);

console.log(`Initialized ${wallets.length} faucet wallets`);
wallets.forEach((w, i) => console.log(`Wallet ${i + 1}: ${w.address}`));

// Track last used wallet index
let currentWalletIndex = 0;

// Get next wallet in round-robin fashion
function getNextWallet() {
  const wallet = wallets[currentWalletIndex];
  currentWalletIndex = (currentWalletIndex + 1) % wallets.length;
  return wallet;
}

// Faucet configuration
const FAUCET_AMOUNT = ethers.parseEther("2"); // 2 OPN
const COOLDOWN_HOURS = 24;

// reCAPTCHA secret key
const RECAPTCHA_SECRET_KEY = process.env.RECAPTCHA_SECRET_KEY;

// Telegram bot configuration
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_GROUP_ID = process.env.TELEGRAM_GROUP_ID;

// Initialize Telegram bot
const telegramBot = TELEGRAM_BOT_TOKEN ? 
  new TelegramBot(TELEGRAM_BOT_TOKEN, { polling: true }) : null;

// Track statistics for reporting
let intervalStats = {
  successful: 0,
  failed: 0,
  uniqueUsers: new Set(),
  failureCategories: {
    ipRateLimit: 0,
    addressRateLimit: 0,
    invalidAddress: 0,
    captchaFailed: 0,
    textCaptchaFailed: 0,
    emptyFaucet: 0,
    transactionError: 0,
    nonceError: 0
  }
};

// Configure svg-captcha for larger display
svgCaptcha.options.width = 300;
svgCaptcha.options.height = 100;
svgCaptcha.options.fontSize = 60;

// Verify reCAPTCHA
const verifyCaptcha = async (token, ip) => {
  try {
    const response = await fetch('https://www.google.com/recaptcha/api/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `secret=${RECAPTCHA_SECRET_KEY}&response=${token}&remoteip=${ip}`
    });
    
    const data = await response.json();
    return data.success;
  } catch (error) {
    console.error('CAPTCHA verification error:', error);
    return false;
  }
};

// Check faucet balance (sum of all wallets)
const checkFaucetBalance = async () => {
  try {
    let totalBalance = BigInt(0);
    for (const wallet of wallets) {
      const balance = await provider.getBalance(wallet.address);
      totalBalance += balance;
    }
    return totalBalance;
  } catch (error) {
    console.error('Error checking faucet balance:', error);
    return BigInt(0);
  }
};

// Validate OPN address
const isValidAddress = (address) => {
  try {
    ethers.getAddress(address);
    return true;
  } catch {
    return false;
  }
};

// Check if IP can claim
const canIpClaim = async (ip) => {
  const lastClaimTime = await redis.get(`claim:${ip}`);
  
  if (!lastClaimTime) {
    return { canClaim: true };
  }
  
  const timeSinceLastClaim = Date.now() - parseInt(lastClaimTime);
  const hoursSinceLastClaim = timeSinceLastClaim / (1000 * 60 * 60);
  
  if (hoursSinceLastClaim >= COOLDOWN_HOURS) {
    return { canClaim: true };
  }
  
  const hoursRemaining = Math.ceil(COOLDOWN_HOURS - hoursSinceLastClaim);
  return { canClaim: false, hoursRemaining };
};

// Send transaction with retry logic
async function sendTransactionWithRetry(address, amount, maxRetries = 3) {
  let lastError;
  
  for (let i = 0; i < maxRetries; i++) {
    try {
      const wallet = getNextWallet();
      console.log(`Attempt ${i + 1}: Using wallet ${currentWalletIndex} (${wallet.address})`);
      
      // Get current gas prices
      const feeData = await provider.getFeeData();
      
      // Ensure proper gas price handling
      let maxFeePerGas = feeData.maxFeePerGas;
      let maxPriorityFeePerGas = feeData.maxPriorityFeePerGas;
      
      // If the fetched values seem too low (less than 1 gwei), use defaults
      const MIN_GAS_PRICE = ethers.parseUnits('1', 'gwei');
      
      if (!maxFeePerGas || maxFeePerGas < MIN_GAS_PRICE) {
        maxFeePerGas = ethers.parseUnits('20', 'gwei');
      }
      
      if (!maxPriorityFeePerGas || maxPriorityFeePerGas < MIN_GAS_PRICE) {
        maxPriorityFeePerGas = ethers.parseUnits('2', 'gwei');
      }
      
      // Ensure priority fee is not higher than max fee
      if (maxPriorityFeePerGas > maxFeePerGas) {
        maxPriorityFeePerGas = maxFeePerGas / 2n;
      }
      
      const tx = await wallet.sendTransaction({
        to: address,
        value: amount,
        gasLimit: 21000,
        maxFeePerGas: maxFeePerGas,
        maxPriorityFeePerGas: maxPriorityFeePerGas
      });
      
      // Track successful transaction
      intervalStats.successful++;
      
      return { tx, wallet: wallet.address };
      
    } catch (error) {
      lastError = error;
      console.error(`Attempt ${i + 1} failed:`, error.message);
      
      if (i === maxRetries - 1) {
        // Track failed transaction on final attempt
        intervalStats.failed++;
        
        // Categorize the error
        if (error.message && error.message.includes('nonce')) {
          intervalStats.failureCategories.nonceError++;
        } else {
          intervalStats.failureCategories.transactionError++;
        }
        
        console.error(`Transaction definitively failed after ${maxRetries} attempts`);
      }
      
      // Wait a bit before retry
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  
  throw lastError;
}

// Send Telegram notification
const sendTelegramNotification = async (message) => {
  if (!telegramBot || !TELEGRAM_GROUP_ID) return;
  
  try {
    await telegramBot.sendMessage(TELEGRAM_GROUP_ID, message, { 
      parse_mode: 'HTML',
      disable_web_page_preview: true 
    });
  } catch (error) {
    console.error('Failed to send Telegram notification:', error);
  }
};

// Check wallet balances
async function checkWalletBalances() {
  const lowBalanceWallets = [];
  
  for (let i = 0; i < wallets.length; i++) {
    const balance = await provider.getBalance(wallets[i].address);
    const balanceInEth = parseFloat(ethers.formatEther(balance));
    
    if (balanceInEth < 100000) { // Alert when below 100k OPN
      lowBalanceWallets.push({
        index: i + 1,
        address: wallets[i].address,
        balance: balanceInEth
      });
    }
  }
  
  return lowBalanceWallets;
}

// Send periodic report
async function sendFaucetReport() {
  const lowBalanceWallets = await checkWalletBalances();
  
  let message = `📊 <b>OPN Faucet Report (10 min)</b>\n\n`;
  message += `✅ Successful: ${intervalStats.successful}\n`;
  message += `❌ Failed: ${intervalStats.failed}\n`;
  message += `👥 Unique Users: ${intervalStats.uniqueUsers.size}\n`;
  
  // Add failure breakdown if there are any failures
  if (intervalStats.failed > 0) {
    message += `\n<b>Failure Breakdown:</b>\n`;
    if (intervalStats.failureCategories.ipRateLimit > 0) 
      message += `• IP Rate Limit: ${intervalStats.failureCategories.ipRateLimit}\n`;
    if (intervalStats.failureCategories.addressRateLimit > 0) 
      message += `• Address Rate Limit: ${intervalStats.failureCategories.addressRateLimit}\n`;
    if (intervalStats.failureCategories.invalidAddress > 0) 
      message += `• Invalid Address: ${intervalStats.failureCategories.invalidAddress}\n`;
    if (intervalStats.failureCategories.captchaFailed > 0) 
      message += `• Google CAPTCHA Failed: ${intervalStats.failureCategories.captchaFailed}\n`;
    if (intervalStats.failureCategories.textCaptchaFailed > 0) 
      message += `• Text CAPTCHA Failed: ${intervalStats.failureCategories.textCaptchaFailed}\n`;
    if (intervalStats.failureCategories.emptyFaucet > 0) 
      message += `• Empty Faucet: ${intervalStats.failureCategories.emptyFaucet}\n`;
    if (intervalStats.failureCategories.transactionError > 0) 
      message += `• Transaction Error: ${intervalStats.failureCategories.transactionError}\n`;
    if (intervalStats.failureCategories.nonceError > 0) 
      message += `• Nonce Error: ${intervalStats.failureCategories.nonceError}\n`;
  }
  
  // Add low balance alerts if any
  if (lowBalanceWallets.length > 0) {
    message += `\n🚨 <b>LOW BALANCE ALERTS:</b>\n`;
    lowBalanceWallets.forEach(wallet => {
      message += `Wallet ${wallet.index}: <b>${wallet.balance.toFixed(2)} OPN</b>\n`;
    });
  } else {
    message += `\n✅ All wallets above 100k OPN`;
  }
  
  // Calculate rates
  const totalAttempts = intervalStats.successful + intervalStats.failed;
  const successRate = totalAttempts > 0 
    ? (intervalStats.successful / totalAttempts * 100).toFixed(1)
    : 0;
  
  message += `\n\n📈 Success Rate: ${successRate}%`;
  
  await sendTelegramNotification(message);
  
  // Reset stats for next interval
  intervalStats = {
    successful: 0,
    failed: 0,
    uniqueUsers: new Set(),
    failureCategories: {
      ipRateLimit: 0,
      addressRateLimit: 0,
      invalidAddress: 0,
      captchaFailed: 0,
      textCaptchaFailed: 0,
      emptyFaucet: 0,
      transactionError: 0,
      nonceError: 0
    }
  };
}

// API Routes

// Health check
app.get('/health', (req, res) => {
  const walletAddresses = wallets.map(w => w.address);
  res.json({ 
    status: 'ok', 
    faucetAddresses: walletAddresses,
    activeWallets: wallets.length
  });
});

// Get faucet info
app.get('/api/faucet/info', async (req, res) => {
  try {
    const balance = await checkFaucetBalance();
    const ip = getIpAddress(req);
    const claimStatus = await canIpClaim(ip);
    
    res.json({
      faucetAddresses: wallets.map(w => w.address),
      balance: ethers.formatEther(balance),
      canClaim: claimStatus.canClaim,
      hoursUntilNextClaim: claimStatus.hoursRemaining || 0
    });
  } catch (error) {
    console.error('Error getting faucet info:', error);
    res.status(500).json({ error: 'Failed to get faucet info' });
  }
});

// Generate text CAPTCHA
app.get('/api/faucet/captcha', async (req, res) => {
  try {
    const captcha = svgCaptcha.create({
      size: 6,
      noise: 2,
      color: true,
      background: '#000000', // Pure black for better contrast
      charPreset: '0123456789abcdefghijklmnopqrstuvwxyz',
      ignoreChars: '0o1il' // Remove confusing characters
    });
    
    // Generate unique ID for this CAPTCHA
    const captchaId = crypto.randomUUID();
    
    // Store in Redis with 5 minute expiry
    await redis.set(`captcha:${captchaId}`, captcha.text.toLowerCase(), {
      EX: 300
    });
    
    res.json({
      captchaId,
      captcha: captcha.data
    });
  } catch (error) {
    console.error('CAPTCHA generation error:', error);
    res.status(500).json({ error: 'Failed to generate CAPTCHA' });
  }
});

// Claim tokens
app.post('/api/faucet/claim', apiLimiter, async (req, res) => {
  try {
    const { address, captchaToken, captchaId, captchaAnswer } = req.body;
    const ip = getIpAddress(req);
    
    // Track unique user at the very beginning - before any validation
    intervalStats.uniqueUsers.add(ip);
    
    // Validate address
    if (!address || !isValidAddress(address)) {
      intervalStats.failed++;
      intervalStats.failureCategories.invalidAddress++;
      return res.status(400).json({ error: 'Invalid address' });
    }
    
    // Verify Google reCAPTCHA
    if (!captchaToken) {
      intervalStats.failed++;
      intervalStats.failureCategories.captchaFailed++;
      return res.status(400).json({ error: 'Google CAPTCHA verification required' });
    }
    
    const captchaValid = await verifyCaptcha(captchaToken, ip);
    if (!captchaValid) {
      intervalStats.failed++;
      intervalStats.failureCategories.captchaFailed++;
      return res.status(400).json({ error: 'Google CAPTCHA verification failed' });
    }
    
    // Verify text CAPTCHA
    if (!captchaId || !captchaAnswer) {
      intervalStats.failed++;
      intervalStats.failureCategories.textCaptchaFailed++;
      return res.status(400).json({ error: 'Text CAPTCHA answer required' });
    }
    
    const storedAnswer = await redis.get(`captcha:${captchaId}`);
    if (!storedAnswer) {
      intervalStats.failed++;
      intervalStats.failureCategories.textCaptchaFailed++;
      return res.status(400).json({ error: 'Text CAPTCHA expired or invalid' });
    }
    
    if (storedAnswer !== captchaAnswer.toLowerCase().trim()) {
      intervalStats.failed++;
      intervalStats.failureCategories.textCaptchaFailed++;
      await redis.del(`captcha:${captchaId}`); // Delete used CAPTCHA
      return res.status(400).json({ error: 'Incorrect CAPTCHA answer' });
    }
    
    // Delete CAPTCHA after successful verification (one-time use)
    await redis.del(`captcha:${captchaId}`);
    
    // Check IP rate limit
    const claimStatus = await canIpClaim(ip);
    if (!claimStatus.canClaim) {
      intervalStats.failed++;
      intervalStats.failureCategories.ipRateLimit++;
      return res.status(429).json({ 
        error: `Please wait ${claimStatus.hoursRemaining} hours before claiming again` 
      });
    }
    
    // Check if address has claimed recently
    const addressLastClaim = await redis.get(`claim:address:${address.toLowerCase()}`);
    if (addressLastClaim) {
      const hoursSinceClaim = (Date.now() - parseInt(addressLastClaim)) / (1000 * 60 * 60);
      if (hoursSinceClaim < COOLDOWN_HOURS) {
        intervalStats.failed++;
        intervalStats.failureCategories.addressRateLimit++;
        return res.status(429).json({ 
          error: `This address has already claimed recently. Please wait ${Math.ceil(COOLDOWN_HOURS - hoursSinceClaim)} hours.` 
        });
      }
    }
    
    // Check faucet balance
    const balance = await checkFaucetBalance();
    if (balance < FAUCET_AMOUNT) {
      intervalStats.failed++;
      intervalStats.failureCategories.emptyFaucet++;
      return res.status(503).json({ error: 'Faucet is empty, please try again later' });
    }
    
    // Send transaction with retry logic
    try {
      const { tx, wallet } = await sendTransactionWithRetry(address, FAUCET_AMOUNT);
      
      // Store claim time for this IP and address
      await redis.set(`claim:${ip}`, Date.now().toString(), {
        EX: COOLDOWN_HOURS * 60 * 60
      });
      
      await redis.set(`claim:address:${address.toLowerCase()}`, Date.now().toString(), {
        EX: COOLDOWN_HOURS * 60 * 60
      });
      
      // Log the claim
      console.log(`Sent ${ethers.formatEther(FAUCET_AMOUNT)} OPN to ${address} from IP ${ip} using wallet ${wallet}`);
      console.log(`Transaction hash: ${tx.hash}`);
      
      res.json({
        success: true,
        txHash: tx.hash,
        amount: ethers.formatEther(FAUCET_AMOUNT),
        recipient: address
      });
      
    } catch (txError) {
      console.error('Transaction failed after retries:', txError);
      // Don't double count - already tracked in sendTransactionWithRetry
      res.status(500).json({ error: 'Transaction failed' });
    }
    
  } catch (error) {
    console.error('Claim error:', error);
    res.status(500).json({ error: 'Failed to process claim' });
  }
});

// Get claim history for current IP
app.get('/api/faucet/status', async (req, res) => {
  try {
    const ip = getIpAddress(req);
    const claimStatus = await canIpClaim(ip);
    
    res.json({
      canClaim: claimStatus.canClaim,
      hoursUntilNextClaim: claimStatus.hoursRemaining || 0
    });
  } catch (error) {
    console.error('Error checking status:', error);
    res.status(500).json({ error: 'Failed to check status' });
  }
});

// Handle Telegram commands
if (telegramBot) {
  telegramBot.onText(/\/update/, async (msg) => {
    if (msg.chat.id.toString() === TELEGRAM_GROUP_ID) {
      await sendFaucetReport();
    }
  });
}

// Start server
app.listen(port, () => {
  console.log(`OPN Faucet API running on port ${port}`);
  console.log(`Active faucet wallets: ${wallets.length}`);
  wallets.forEach((w, i) => console.log(`  Wallet ${i + 1}: ${w.address}`));
  console.log(`CAPTCHA enabled: ${!!RECAPTCHA_SECRET_KEY}`);
  console.log(`Text CAPTCHA: Enabled`);
  console.log(`Telegram notifications: ${!!telegramBot ? 'enabled' : 'disabled'}`);
});

// Send report every 10 minutes
const reportInterval = setInterval(() => {
  sendFaucetReport();
}, 10 * 60 * 1000); // Every 10 minutes

// Initial startup notification
setTimeout(() => {
  if (telegramBot && TELEGRAM_GROUP_ID) {
    checkWalletBalances().then(lowBalanceWallets => {
      let startupMessage = '🤖 <b>OPN Faucet Bot Started</b>\n\n';
      startupMessage += `Active Wallets: ${wallets.length}\n`;
      startupMessage += `Security: Google + Text CAPTCHA\n\n`;
      
      if (lowBalanceWallets.length > 0) {
        startupMessage += '⚠️ Low balance wallets detected!\n';
      } else {
        startupMessage += '✅ All wallets have sufficient balance\n';
      }
      
      startupMessage += '\n📊 Sending reports every 10 minutes\n';
      startupMessage += '💬 Use /update to get stats on demand';
      
      sendTelegramNotification(startupMessage);
    });
  }
}, 5000);

// Graceful shutdown
process.on('SIGINT', async () => {
  // Send final report before shutdown
  await sendFaucetReport();
  clearInterval(reportInterval);
  await redis.quit();
  process.exit(0);
});