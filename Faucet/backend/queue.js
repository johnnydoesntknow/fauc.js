// backend/queue.js - OPTIMIZED VERSION
import Bull from 'bull';
import { ethers } from 'ethers';
import dotenv from 'dotenv';

dotenv.config();

// Create a queue for processing faucet claims
export const claimQueue = new Bull('faucet-claims', {
  redis: {
    host: 'localhost',
    port: 6379,
    password: 'ADMINIOPn1232025!'
  }
});

// Initialize provider and wallets
const provider = new ethers.JsonRpcProvider(process.env.RPC_URL);
const wallets = [
  new ethers.Wallet(process.env.FAUCET_PRIVATE_KEY || process.env.FAUCET_PRIVATE_KEY_1, provider),
  process.env.FAUCET_PRIVATE_KEY_2 ? new ethers.Wallet(process.env.FAUCET_PRIVATE_KEY_2, provider) : null,
  process.env.FAUCET_PRIVATE_KEY_3 ? new ethers.Wallet(process.env.FAUCET_PRIVATE_KEY_3, provider) : null
].filter(w => w !== null);

console.log(`Initialized ${wallets.length} faucet wallets`);

// Create a separate queue processor for EACH wallet
wallets.forEach((wallet, index) => {
  // Each wallet gets its own processor
  claimQueue.process(`wallet-${index}`, 1, async (job) => {
    const { address, ip } = job.data;
    
    try {
      console.log(`Wallet ${index + 1} (${wallet.address}) processing ${address}`);
      
      // Send transaction
      const tx = await wallet.sendTransaction({
        to: address,
        value: ethers.parseEther("10"),
        gasLimit: 21000,
        maxFeePerGas: ethers.parseUnits('20', 'gwei'),
        maxPriorityFeePerGas: ethers.parseUnits('2', 'gwei')
      });
      
      console.log(`Wallet ${index + 1} sent tx: ${tx.hash}`);
      
      // Don't wait for confirmation - move to next immediately
      // Just wait for tx to be accepted by mempool
      tx.wait().then(receipt => {
        console.log(`Tx ${tx.hash} confirmed in block ${receipt.blockNumber}`);
      }).catch(err => {
        console.error(`Tx ${tx.hash} failed to confirm:`, err.message);
      });
      
      return {
        success: true,
        txHash: tx.hash,
        amount: '10.0'
      };
      
    } catch (error) {
      console.error(`Wallet ${index + 1} transaction failed:`, error.message);
      // Wait a bit before this wallet can process again
      await new Promise(resolve => setTimeout(resolve, 2000));
      throw error;
    }
  });
});

// Distribute jobs across wallets
let nextWalletIndex = 0;
claimQueue.on('waiting', async (jobId) => {
  const job = await claimQueue.getJob(jobId);
  if (job && !job.opts.repeat) {
    // Assign to next wallet processor
    await job.update({ ...job.data, processor: `wallet-${nextWalletIndex}` });
    nextWalletIndex = (nextWalletIndex + 1) % wallets.length;
  }
});

// Clean up completed jobs
claimQueue.on('completed', (job) => {
  job.remove();
});

// Log queue stats
setInterval(async () => {
  const counts = await claimQueue.getJobCounts();
  if (counts.waiting > 0 || counts.active > 0) {
    console.log('Queue:', counts);
  }
}, 5000);