import React, { useState, useEffect, useRef } from 'react';
import { AlertCircle, CheckCircle, ExternalLink, Copy, RefreshCw, Loader2 } from 'lucide-react';
import ReactGA from 'react-ga4';

const OPNFaucet = () => {
  const [address, setAddress] = useState('');
  const [status, setStatus] = useState('idle'); // idle, loading, success, error
  const [message, setMessage] = useState('');
  const [cooldownTime, setCooldownTime] = useState(null);
  const [copied, setCopied] = useState(false);
  const [network] = useState('OPN Testnet');
  const [token] = useState('OPN Coin');
  const [faucetBalance, setFaucetBalance] = useState('0');
  const [txHash, setTxHash] = useState('');
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaLoaded, setCaptchaLoaded] = useState(false);
  const [canRetry, setCanRetry] = useState(false);
  const captchaRef = useRef(null);
  
  // Text CAPTCHA state
  const [textCaptcha, setTextCaptcha] = useState({ id: '', svg: '' });
  const [textCaptchaAnswer, setTextCaptchaAnswer] = useState('');
  const [isLoadingTextCaptcha, setIsLoadingTextCaptcha] = useState(false);

  // Backend API URL - update this to match your backend
  const API_URL = process.env.REACT_APP_API_URL || 'http://localhost:3001';
  
  // reCAPTCHA site key - you'll need to replace this with your own
  const RECAPTCHA_SITE_KEY = process.env.REACT_APP_RECAPTCHA_SITE_KEY || 'YOUR_SITE_KEY_HERE';

  // Add custom styles for reCAPTCHA and text CAPTCHA
  useEffect(() => {
    const style = document.createElement('style');
    style.textContent = `
      .recaptcha-wrapper {
        transition: all 0.3s ease;
      }
      .recaptcha-wrapper:hover {
        border-color: rgba(147, 51, 234, 0.5);
      }
      /* Scale down slightly to fit better */
      .g-recaptcha {
        transform: scale(0.98);
        transform-origin: center;
      }
      /* Style for SVG CAPTCHA */
      .svg-captcha-container svg {
        max-width: 100%;
        height: auto;
      }
    `;
    document.head.appendChild(style);
    return () => document.head.removeChild(style);
  }, []);

  // Network configuration for MetaMask
  const networkConfig = {
    chainId: '0x3d8', 
    chainName: 'IOPN Testnet',
    rpcUrls: ['https://testnet-rpc.iopn.tech'], 
    blockExplorerUrls: ['https://testnet.iopn.tech'],
    nativeCurrency: {
      name: 'OPN',
      symbol: 'OPN',
      decimals: 18
    }
  };

  const faucetAddress = '0x05b2fe1d1Ae9B69dAeb16090Af4841E7DA09B111';

  // Function to fetch new text CAPTCHA
  const fetchTextCaptcha = async () => {
    setIsLoadingTextCaptcha(true);
    try {
      const response = await fetch(`${API_URL}/api/faucet/captcha`);
      const data = await response.json();
      setTextCaptcha({
        id: data.captchaId,
        svg: data.captcha
      });
      setTextCaptchaAnswer(''); // Clear previous answer
    } catch (error) {
      console.error('Failed to load text CAPTCHA:', error);
    } finally {
      setIsLoadingTextCaptcha(false);
    }
  };

  // Load text CAPTCHA on component mount
  useEffect(() => {
    fetchTextCaptcha();
  }, []);

  // Load reCAPTCHA script
  useEffect(() => {
    // Don't load if no site key
    if (!RECAPTCHA_SITE_KEY || RECAPTCHA_SITE_KEY === 'YOUR_SITE_KEY_HERE') {
      console.error('reCAPTCHA site key not configured. Please set REACT_APP_RECAPTCHA_SITE_KEY environment variable.');
      return;
    }

    // Check if script already exists
    const existingScript = document.querySelector('script[src*="recaptcha"]');
    if (existingScript) {
      existingScript.remove();
    }

    const script = document.createElement('script');
    script.src = 'https://www.google.com/recaptcha/api.js?onload=onRecaptchaLoad&render=explicit';
    script.async = true;
    script.defer = true;
    
    // Create global callback function
    window.onRecaptchaLoad = () => {
      console.log("Hello World From IOPn")
      
      if (window.grecaptcha && window.grecaptcha.render) {
        // Wait a bit for React to render the container
        setTimeout(() => {
          if (captchaRef.current && window.recaptchaWidgetId === undefined) {
            try {
              // Ensure the container is empty
              captchaRef.current.innerHTML = '';
              
              const widgetId = window.grecaptcha.render(captchaRef.current, {
                sitekey: RECAPTCHA_SITE_KEY,
                theme: 'dark', // Use Google's dark theme
                callback: (token) => {
                  console.log('CAPTCHA solved');
                  setCaptchaToken(token);
                },
                'expired-callback': () => {
                  console.log('CAPTCHA expired');
                  setCaptchaToken('');
                },
                'error-callback': () => {
                  console.error('reCAPTCHA error');
                  setCaptchaToken('');
                }
              });
              
              // Store widget ID for reset functionality
              window.recaptchaWidgetId = widgetId;
              setCaptchaLoaded(true);
          
            } catch (error) {
              console.error('Error rendering reCAPTCHA:', error);
            }
          } else if (window.recaptchaWidgetId !== undefined) {
            console.log('reCAPTCHA already rendered, skipping');
            setCaptchaLoaded(true); // Make sure UI knows it's loaded
          } else {
            console.log('Container not ready, will not retry');
          }
        }, 100);
      }
    };

    document.head.appendChild(script);

    // Add error handling
    script.onerror = () => {
      console.error('Failed to load reCAPTCHA script');
      setCaptchaLoaded(false);
    };

    return () => {
      if (window.onRecaptchaLoad) {
        delete window.onRecaptchaLoad;
      }
      if (window.recaptchaWidgetId !== undefined) {
        delete window.recaptchaWidgetId;
      }
      const script = document.querySelector('script[src*="recaptcha"]');
      if (script && document.head.contains(script)) {
        document.head.removeChild(script);
      }
    };
  }, []);

  // Reset captcha after claim
  const resetCaptcha = () => {
    if (window.grecaptcha && window.grecaptcha.reset && window.recaptchaWidgetId !== undefined) {
      try {
        window.grecaptcha.reset(window.recaptchaWidgetId);
      } catch (error) {
        console.error('Error resetting reCAPTCHA:', error);
      }
    }
    setCaptchaToken('');
  };

  // Check faucet status and balance
  const checkFaucetStatus = async () => {
    try {
      const response = await fetch(`${API_URL}/api/faucet/info`);
      const data = await response.json();
      const balance = (Number(data.balance)).toFixed(2); // Convert from wei to OPN
      
      setFaucetBalance(balance);
      
      if (!data.canClaim && data.hoursUntilNextClaim > 0) {
        setCooldownTime(data.hoursUntilNextClaim);
      } else {
        setCooldownTime(null);
      }
    } catch (error) {
      console.error('Error checking faucet status:', error);
    }
  };

  const validateAddress = (addr) => {
    return /^0x[a-fA-F0-9]{40}$/.test(addr);
  };

  const addToMetaMask = async () => {
    try {
      if (typeof window.ethereum === 'undefined') {
        alert('Please install MetaMask to use this feature');
        return;
      }

      await window.ethereum.request({
        method: 'wallet_addEthereumChain',
        params: [networkConfig]
      });
    } catch (error) {
      console.error('Error adding network:', error);
    }
  };

  const viewExplorer = () => {
    window.open(networkConfig.blockExplorerUrls[0], '_blank');
  };

  const copyAddress = () => {
    navigator.clipboard.writeText(faucetAddress);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const claimTokens = async () => {
    if (!validateAddress(address)) {
      setStatus('error');
      setMessage('Please enter a valid hexadecimal address');
      setCanRetry(false);
      return;
    }

    if (!captchaToken) {
      setStatus('error');
      setMessage('Please complete the Google CAPTCHA verification');
      setCanRetry(false);
      return;
    }

    if (!textCaptchaAnswer) {
      setStatus('error');
      setMessage('Please enter the text CAPTCHA');
      setCanRetry(false);
      return;
    }

    setStatus('loading');
    setMessage('');
    setTxHash('');
    setCanRetry(false);

    try {
      const response = await fetch(`${API_URL}/api/faucet/claim`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ 
          address,
          captchaToken,
          captchaId: textCaptcha.id,
          captchaAnswer: textCaptchaAnswer
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        setStatus('error');
        
        // If text CAPTCHA was wrong, refresh it
        if (data.error === 'Incorrect CAPTCHA answer' || data.error === 'Text CAPTCHA expired or invalid') {
          fetchTextCaptcha();
        }
        
        // Check if it's a transaction failure (500 error)
        if (response.status === 500 && data.error === 'Transaction failed') {
          setMessage('Transaction failed due to network congestion. Please try again in a few moments.');
          setCanRetry(true);
          
          // Auto clear error after 10 seconds
          setTimeout(() => {
            if (status === 'error' && canRetry) {
              setStatus('idle');
              setMessage('');
              setCanRetry(false);
            }
          }, 10000);
        } else {
          setMessage(data.error || 'Failed to claim tokens');
          setCanRetry(false);
          
          if (response.status === 429) {
            const statusResponse = await fetch(`${API_URL}/api/faucet/status`);
            const statusData = await statusResponse.json();
            setCooldownTime(statusData.hoursUntilNextClaim);
          }
        }
        
        resetCaptcha();
        return;
      }

      // Direct success
      setStatus('success');
      setMessage(`Successfully sent ${data.amount} OPN to ${data.recipient.slice(0, 6)}...${data.recipient.slice(-4)}`);
      setTxHash(data.txHash);
      
      ReactGA.event({
        category: 'Faucet',
        action: 'Claim',
        label: 'OPN',
        value: 2
      });

      resetCaptcha();
      fetchTextCaptcha(); // Get new text CAPTCHA for next claim
      setTimeout(() => {
        checkFaucetStatus();
      }, 2000);
      
      setTimeout(() => {
        setAddress('');
        setStatus('idle');
        setMessage('');
        setTxHash('');
      }, 10000);
      
    } catch (error) {
      console.error('Claim error:', error);
      setStatus('error');
      setMessage('Network error. Please check your connection and try again.');
      setCanRetry(true);
      resetCaptcha();
      
      // Auto clear error after 10 seconds
      setTimeout(() => {
        if (status === 'error' && canRetry) {
          setStatus('idle');
          setMessage('');
          setCanRetry(false);
        }
      }, 10000);
    }
  };

  useEffect(() => {
    checkFaucetStatus();
    // Check status every 30 seconds
    const interval = setInterval(checkFaucetStatus, 30000);
    return () => clearInterval(interval);
  }, []);

  return (
    <div className="min-h-screen bg-black relative overflow-hidden">
      {/* Background gradient matching website */}
      <div className="absolute inset-0">
        <div className="absolute inset-0" style={{
          background: 'radial-gradient(ellipse at top left, rgba(147, 51, 234, 0.4) 0%, transparent 40%)',
        }}></div>
        <div className="absolute inset-0" style={{
          background: 'radial-gradient(ellipse at bottom right, rgba(147, 51, 234, 0.3) 0%, transparent 50%)',
        }}></div>
      </div>

      {/* Main content */}
      <div className="relative z-10 w-full min-h-screen flex flex-col">
        {/* Header */}
        <div className="pt-12 pb-8">
          <div className="container mx-auto px-4 max-w-4xl text-center">
            {/* Logo */}
            <div className="flex justify-center mb-6">
              <img 
                src="/logo.png" // Update this path to your actual logo
                alt="OPN Logo" 
                className="h-16 w-auto" // Adjust height as needed
              />
            </div>
            <h1 className="text-5xl font-light text-white mb-2" style={{ fontFamily: 'system-ui, -apple-system, sans-serif' }}>
              OPN Chain Faucet
            </h1>
            <p className="text-gray-400">
              Request test tokens for development on OPN Testnet
            </p>
          </div>
        </div>

        {/* Main Content */}
        <div className="flex-1 container mx-auto px-4 max-w-2xl">
          {/* Main Card */}
          <div className="bg-gray-900/30 backdrop-blur-sm rounded-2xl p-8 border border-gray-800/50">
            {/* Network and Token */}
            <div className="space-y-4 mb-6">
              <div>
                <label className="block text-sm font-medium text-gray-400 mb-2">
                  Select Network
                </label>
                <div className="w-full px-4 py-3 bg-black/40 border border-gray-800 rounded-xl text-white">
                  {network}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-sm font-medium text-gray-400">
                    Select Token
                  </label>
                 
                </div>
                <div className="w-full px-4 py-3 bg-black/40 border border-gray-800 rounded-xl text-white">
                  {token}
                </div>
              </div>
            </div>

            {/* Info text */}
            <p className="text-gray-400 mb-6 text-center">
              Drops are limited to <span className="font-semibold text-white">1 request in 24 hours.</span>
            </p>

            {/* Address Input */}
            <div className="mb-6">
              <label htmlFor="wallet-address" className="sr-only">Wallet Address</label>
              <input
                id="wallet-address"
                name="wallet-address"
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Receiving Wallet Address (0x...)"
                className="w-full px-4 py-3 bg-black/40 border border-gray-800 rounded-xl text-white placeholder-gray-600 focus:outline-none focus:border-purple-500/50 transition-all"
                disabled={status === 'loading'}
              />
            </div>

            {/* Text CAPTCHA */}
            <div className="mb-6">
              <label className="block text-sm font-medium text-gray-400 mb-2">
                Security Check - Type the characters below
              </label>
              <div className="bg-black/40 border border-gray-800 rounded-xl p-4">
                <div className="flex flex-col sm:flex-row items-center justify-between mb-3 gap-3">
                  <div className="flex-1 w-full flex justify-center" style={{ minHeight: '100px' }}>
                    {isLoadingTextCaptcha ? (
                      <div className="flex items-center justify-center h-full">
                        <Loader2 className="w-6 h-6 animate-spin text-gray-400" />
                      </div>
                    ) : (
                      <div 
                        dangerouslySetInnerHTML={{ __html: textCaptcha.svg }}
                        className="svg-captcha-container flex items-center justify-center w-full"
                        style={{
                          backgroundColor: 'rgba(0, 0, 0, 0.4)',
                          border: '1px solid rgb(31, 41, 55)',
                          borderRadius: '12px',
                          padding: '20px',
                          maxWidth: '340px',
                          width: '100%',
                          minHeight: '120px',
                          filter: 'brightness(1.5) contrast(1.2)' // Make colors lighter and more vibrant
                        }}
                      />
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={fetchTextCaptcha}
                    className="sm:ml-3 p-2 hover:bg-gray-800 rounded-lg transition-colors"
                    disabled={isLoadingTextCaptcha}
                    title="Refresh CAPTCHA"
                  >
                    <RefreshCw className={`w-4 h-4 text-gray-400 ${isLoadingTextCaptcha ? 'animate-spin' : ''}`} />
                  </button>
                </div>
                <input
                  type="text"
                  value={textCaptchaAnswer}
                  onChange={(e) => setTextCaptchaAnswer(e.target.value)}
                  placeholder="Enter the text above"
                  className="w-full px-4 py-3 bg-black/40 border border-gray-800 rounded-xl 
                           text-white placeholder-gray-600 focus:outline-none focus:border-purple-500/50 
                           transition-all text-center"
                  disabled={status === 'loading'}
                  maxLength="10"
                />
              </div>
            </div>

            {/* Google CAPTCHA */}
            <div className="mb-6 flex justify-center min-h-[78px]">
              {!captchaLoaded && RECAPTCHA_SITE_KEY && RECAPTCHA_SITE_KEY !== 'YOUR_SITE_KEY_HERE' && (
                <div className="text-gray-400 text-sm absolute">Loading CAPTCHA...</div>
              )}
              <div className={`recaptcha-wrapper inline-block bg-black/30 border border-gray-800/50 rounded-xl p-2 backdrop-blur-sm transition-opacity duration-300 ${captchaLoaded ? 'opacity-100' : 'opacity-0'}`}>
                <div ref={captchaRef} id="recaptcha-container"></div>
              </div>
            </div>

            {/* Warning Message */}
            <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-4 mb-6">
              <p className="text-red-400 text-center text-sm">
                This is a testnet faucet. Funds are not real.
              </p>
            </div>

            {/* Claim Button */}
            <button
              onClick={claimTokens}
              disabled={status === 'loading' || !!cooldownTime || !captchaToken || !textCaptchaAnswer}
              className={`w-full py-4 px-6 rounded-xl font-medium text-white transition-all duration-200 ${
                status === 'loading' || !!cooldownTime || !captchaToken || !textCaptchaAnswer
                  ? 'bg-gray-800 cursor-not-allowed opacity-50'
                  : 'bg-purple-600 hover:bg-purple-700'
              }`}
            >
              {status === 'loading' ? (
                <span className="flex items-center justify-center">
                  <svg className="animate-spin h-5 w-5 mr-3" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                  </svg>
                  Processing...
                </span>
              ) : (
                'REQUEST 2 OPN'
              )}
            </button>

            {/* Status Messages */}
            {(cooldownTime && status === 'idle') || message ? (
              <div className="mt-6">
                {cooldownTime && status === 'idle' && (
                  <div className="flex items-center justify-center space-x-2 text-yellow-500 bg-yellow-500/10 border border-yellow-500/30 p-3 rounded-xl">
                    <AlertCircle className="w-4 h-4" />
                    <p className="text-sm">You can claim again in {cooldownTime} hours</p>
                  </div>
                )}

                {message && (
                  <div className={`flex items-center justify-center space-x-2 p-3 rounded-xl ${
                    status === 'success' 
                      ? 'bg-green-500/10 border border-green-500/30 text-green-400' 
                      : 'bg-red-500/10 border border-red-500/30 text-red-400'
                  }`}>
                    {status === 'success' ? (
                      <CheckCircle className="w-4 h-4" />
                    ) : (
                      <AlertCircle className="w-4 h-4" />
                    )}
                    <div className="w-full">
                      <p className="text-sm">{message}</p>
                      {txHash && (
                        <a 
                          href={`${networkConfig.blockExplorerUrls[0]}/tx/${txHash}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs underline hover:no-underline mt-1 inline-block text-purple-400"
                        >
                          View transaction
                        </a>
                      )}
                      {canRetry && status === 'error' && (
                        <button
                          onClick={() => {
                            setStatus('idle');
                            setMessage('');
                            setCanRetry(false);
                            // Keep address, user just needs new captcha
                          }}
                          className="text-xs font-medium bg-purple-600/20 hover:bg-purple-600/30 px-3 py-1 rounded-lg mt-2 transition-colors"
                        >
                          Try Again
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </div>

          {/* Bottom Actions */}
          <div className="mt-8 grid grid-cols-2 gap-4">
            <button
              onClick={addToMetaMask}
              className="flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-gray-900/30 backdrop-blur-sm border border-gray-800/50 text-white hover:bg-gray-900/50 transition-all"
            >
              <img src="https://images.ctfassets.net/clixtyxoaeas/4rnpEzy1ATWRKVBOLxZ1Fm/a74dc1eed36d23d7ea6030383a4d5163/MetaMask-icon-fox.svg" alt="MetaMask" className="w-5 h-5" />
              <span className="text-sm font-medium">Add to Metamask</span>
            </button>
            
            <button
              onClick={viewExplorer}
              className="flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-gray-900/30 backdrop-blur-sm border border-gray-800/50 text-white hover:bg-gray-900/50 transition-all"
            >
              <ExternalLink className="w-4 h-4" />
              <span className="text-sm font-medium">Block Explorer</span>
            </button>
          </div>

          {/* Return Address */}
          <div className="mt-6 mb-12 bg-gray-900/30 backdrop-blur-sm rounded-xl p-6 border border-gray-800/50">
            <p className="text-gray-400 text-sm mb-3 text-center">
              Return unused tokens to faucet:
            </p>
            
            <div className="flex items-center gap-2 bg-black/40 border border-gray-800 p-3 rounded-xl">
              <code className="flex-1 text-purple-400 text-xs font-mono break-all">
                {faucetAddress}
              </code>
              <button
                onClick={copyAddress}
                className="p-2 hover:bg-gray-800 rounded-lg transition-colors"
                title="Copy address"
              >
                {copied ? (
                  <CheckCircle className="w-4 h-4 text-green-500" />
                ) : (
                  <Copy className="w-4 h-4 text-gray-500" />
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Footer - unchanged */}
        <footer className="mt-16 mb-8">
          <div className="max-w-4xl mx-auto px-4">
            <div className="border-t border-gray-800/30 pt-8">
              {/* Links Section */}
              <div className="flex flex-col items-center gap-6 mb-6">
                <div className="flex flex-wrap justify-center gap-8">
                  <a 
                    href="https://iopn.io" 
                    target="_blank" 
                    rel="noopener noreferrer"
                    className="text-gray-400 hover:text-white transition-colors text-sm font-medium"
                  >
                    Website
                  </a>
                  <a 
                    href="https://iopn.gitbook.io/iopn/developer-docs" 
                    target="_blank" 
                    rel="noopener noreferrer"
                    className="text-gray-400 hover:text-white transition-colors text-sm font-medium"
                  >
                    Documentation
                  </a>
                  <a 
                    href="https://testnet.iopn.tech" 
                    target="_blank" 
                    rel="noopener noreferrer"
                    className="text-gray-400 hover:text-white transition-colors text-sm font-medium"
                  >
                    Explorer
                  </a>
                </div>
                
                {/* Social Icons */}
                <div className="flex gap-4">
           
                  <a 
                    href="https://x.com/iopn_io" 
                    target="_blank" 
                    rel="noopener noreferrer"
                    className="text-gray-400 hover:text-white transition-colors text-sm font-medium"
                  >
                    X(Twitter)
                  </a>

                     <a 
                    href="https://discord.gg/iopn" 
                    target="_blank" 
                    rel="noopener noreferrer"
                    className="text-gray-400 hover:text-white transition-colors text-sm font-medium"
                  >
                    Discord
                  </a>
                  
              
                </div>
              </div>
              
              {/* Copyright */}
              <div className="text-center">
                <p className="text-gray-500 text-xs">
                  © {new Date().getFullYear()} OPN Chain • Testnet Faucet v1.3
                </p>
                <p className="text-gray-600 text-xs mt-2">
                  Built with 💜 by the IOPn Team
                </p>
              </div>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
};

export default OPNFaucet;