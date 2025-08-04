import puppeteer from "puppeteer-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";
import AdblockerPlugin from "puppeteer-extra-plugin-adblocker";
import { DEFAULT_INTERCEPT_RESOLUTION_PRIORITY } from "puppeteer";
import type { ElementHandle } from "puppeteer";
import { IGpassword, IGusername } from "../secret";
import logger from "../config/logger";
import { Instagram_cookiesExist, loadCookies, saveCookies } from "../utils";
import { runAgent } from "../Agent";
import { getInstagramCommentSchema } from "../Agent/schema";
import { Server } from "proxy-chain";

// ===================== CONFIGURAZIONI =====================
const CONFIG = {
  // Orari di lavoro (formato HH:MM) - randomici tra min e max
  WORKING_HOURS: {
    START: {
      MIN: "07:30",    // Ora minima di inizio
      MAX: "08:30"     // Ora massima di inizio
    },
    END: {
      MIN: "19:00",    // Ora minima di fine
      MAX: "20:30"     // Ora massima di fine
    }
  },
  
  // Pause e timing (in millisecondi)
  DELAYS: {
    BETWEEN_POSTS: {
      MIN: 600000,   // 10 minuti (minimo)
      MAX: 1200000   // 20 minuti (massimo)
    },
    AFTER_LIKE: 2000,           // 2 secondi
    AFTER_INTERACTION: 30000,   // 30 secondi prima del refresh
    AFTER_COMMENT_CLICK: 500,   // 0.5 secondi
    AFTER_COMMENT_TYPE: 1000,   // 1 secondo
    AFTER_COMMENT_POST: 3000,   // 3 secondi
    EXPAND_CAPTION: 1000,       // 1 secondo
    KEYBOARD_DELAY: 500         // 0.5 secondi
  },
  
  // Altre impostazioni
  MAX_POSTS_PER_SESSION: 50
};
// ========================================================

// Add plugins
puppeteer.use(StealthPlugin());
puppeteer.use(
  AdblockerPlugin({
    interceptResolutionPriority: DEFAULT_INTERCEPT_RESOLUTION_PRIORITY,
  })
);

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Generate random working hours for the day
let dailyWorkingHours: { start: Date; end: Date } | null = null;
let lastDateCheck = '';

// Helper function to parse time string (HH:MM) and convert to minutes
const timeToMinutes = (timeStr: string): number => {
  const [hours, minutes] = timeStr.split(':').map(Number);
  return hours * 60 + minutes;
};

// Helper function to convert minutes back to time string
const minutesToTime = (minutes: number): string => {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${hours.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}`;
};

// Helper function to create Date object with specific time
const createTimeDate = (timeStr: string): Date => {
  const [hours, minutes] = timeStr.split(':').map(Number);
  const date = new Date();
  date.setHours(hours, minutes, 0, 0);
  return date;
};

const getDailyWorkingHours = () => {
  const today = new Date().toDateString();
  
  // Generate new hours if it's a new day or first time
  if (dailyWorkingHours === null || lastDateCheck !== today) {
    // Convert time strings to minutes for easier calculation
    const startMinMinutes = timeToMinutes(CONFIG.WORKING_HOURS.START.MIN);
    const startMaxMinutes = timeToMinutes(CONFIG.WORKING_HOURS.START.MAX);
    const endMinMinutes = timeToMinutes(CONFIG.WORKING_HOURS.END.MIN);
    const endMaxMinutes = timeToMinutes(CONFIG.WORKING_HOURS.END.MAX);
    
    // Generate random times in minutes
    const randomStartMinutes = Math.floor(
      Math.random() * (startMaxMinutes - startMinMinutes + 1)
    ) + startMinMinutes;
    
    const randomEndMinutes = Math.floor(
      Math.random() * (endMaxMinutes - endMinMinutes + 1)
    ) + endMinMinutes;
    
    // Convert back to time strings and create Date objects
    const startTime = minutesToTime(randomStartMinutes);
    const endTime = minutesToTime(randomEndMinutes);
    
    dailyWorkingHours = {
      start: createTimeDate(startTime),
      end: createTimeDate(endTime)
    };
    
    lastDateCheck = today;
    
    logger.info(`📅 Today's working hours: ${startTime} - ${endTime}`);
  }
  
  return dailyWorkingHours;
};

// Function to check if current time is within working hours
const isWithinWorkingHours = (): boolean => {
  const now = new Date();
  const todayHours = getDailyWorkingHours();
  
  // Create time-only comparison (ignore date part)
  const currentTime = new Date();
  currentTime.setHours(now.getHours(), now.getMinutes(), 0, 0);
  
  const startTime = new Date();
  startTime.setHours(todayHours.start.getHours(), todayHours.start.getMinutes(), 0, 0);
  
  const endTime = new Date();
  endTime.setHours(todayHours.end.getHours(), todayHours.end.getMinutes(), 0, 0);
  
  return currentTime >= startTime && currentTime < endTime;
};

// Function to calculate time until next working period starts
const getTimeUntilWorkingHours = (): number => {
  const now = new Date();
  const todayHours = getDailyWorkingHours();
  
  // Create proper date objects for comparison
  const currentTime = new Date();
  const startTime = new Date();
  startTime.setHours(todayHours.start.getHours(), todayHours.start.getMinutes(), 0, 0);
  
  if (currentTime < startTime) {
    // Before start time - wait until start time today
    return startTime.getTime() - currentTime.getTime();
  } else {
    // After end time - wait until start time tomorrow
    // Reset daily hours for tomorrow
    dailyWorkingHours = null;
    const tomorrowHours = getDailyWorkingHours();
    
    const target = new Date(now);
    target.setDate(target.getDate() + 1);
    target.setHours(tomorrowHours.start.getHours(), tomorrowHours.start.getMinutes(), 0, 0);
    return target.getTime() - now.getTime();
  }
};

async function runInstagram() {
  while (true) {
    // Check if we're within working hours before starting
    if (!isWithinWorkingHours()) {
      const waitTime = getTimeUntilWorkingHours();
      const waitHours = Math.floor(waitTime / (1000 * 60 * 60));
      const waitMinutes = Math.floor((waitTime % (1000 * 60 * 60)) / (1000 * 60));
      const todayHours = getDailyWorkingHours();
      
      const startTimeStr = `${todayHours.start.getHours().toString().padStart(2, '0')}:${todayHours.start.getMinutes().toString().padStart(2, '0')}`;
      const endTimeStr = `${todayHours.end.getHours().toString().padStart(2, '0')}:${todayHours.end.getMinutes().toString().padStart(2, '0')}`;
      
      logger.info(`Outside working hours (${startTimeStr}-${endTimeStr}). Sleeping for ${waitHours}h ${waitMinutes}m until next working period.`);
      console.log(`🌙 No browser needed. Sleeping until ${startTimeStr}. Current time: ${new Date().toLocaleTimeString()}`);
      
      await delay(waitTime);
      continue; // Go back to check working hours (should be true now)
    }

    // We're in working hours - start browser and work session
    logger.info(`🌅 Starting work session at ${new Date().toLocaleTimeString()}`);
    
    const server = new Server({ port: 8000 });
    await server.listen();
    const proxyUrl = "http://localhost:8000";

    const browser = await puppeteer.launch({
      executablePath: "/usr/bin/chromium-browser",
      headless: false,
      args: [
        `--proxy-server=${proxyUrl}`,
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--start-maximized",
      ],
    });

    const page = await browser.newPage();
    const cookiesPath = "./cookies/Instagramcookies.json";

    const checkCookies = await Instagram_cookiesExist();
    logger.info(`Checking cookies existence: ${checkCookies}`);

    if (checkCookies) {
      const cookies = await loadCookies(cookiesPath);
      await page.setCookie(...cookies);
      logger.info("Cookies loaded and set on the page.");
      await page.goto("https://www.instagram.com/", { waitUntil: "networkidle2" });

      const isLoggedIn = await page.$("a[href='/direct/inbox/']");
      if (isLoggedIn) {
        logger.info("Login verified with cookies.");
      } else {
        logger.warn("Cookies invalid or expired. Logging in again...");
        await loginWithCredentials(page, browser);
      }
    } else {
      await loginWithCredentials(page, browser);
    }

    await page.screenshot({ path: "logged_in.png" });
    await page.goto("https://www.instagram.com/");

    // Work session loop - continue until work hours end
    while (isWithinWorkingHours()) {
      logger.info(`🔥 Working hours active. Starting interaction cycle at ${new Date().toLocaleTimeString()}`);
      
      try {
        await interactWithPosts(page);
      } catch (error) {
        logger.error("Error during interaction:", error);
        // Continue working even if there's an error
      }
      
      // Check if we're still in working hours after interaction
      if (isWithinWorkingHours()) {
        logger.info(`Interaction cycle complete, waiting ${CONFIG.DELAYS.AFTER_INTERACTION / 1000} seconds before refreshing...`);
        await delay(CONFIG.DELAYS.AFTER_INTERACTION);
        try {
          await page.reload({ waitUntil: "networkidle2" });
        } catch (e) {
          logger.warn("Error reloading page: " + e);
        }
      }
    }

    // Work hours ended - close browser
    logger.info(`🌙 Work hours ended at ${new Date().toLocaleTimeString()}. Closing browser and going to sleep.`);
    
    try {
      await browser.close();
      await server.close(true); // true = close all connections
      console.log("✅ Browser and proxy server closed successfully.");
    } catch (error) {
      logger.error("Error closing browser:", error);
    }
    
    // Loop will restart and check working hours again
  }
}

const loginWithCredentials = async (page: any, browser: any) => {
  try {
    await page.goto("https://www.instagram.com/accounts/login/");
    await page.waitForSelector('input[name="username"]');
    await page.type('input[name="username"]', IGusername);
    await page.type('input[name="password"]', IGpassword);
    await page.click('button[type="submit"]');
    await page.waitForNavigation();
    const cookies = await browser.cookies();
    await saveCookies("./cookies/Instagramcookies.json", cookies);
  } catch (error) {
    logger.error("Error logging in with credentials:", error);
  }
};

async function interactWithPosts(page: any) {
  let postIndex = 1;
  const maxPosts = CONFIG.MAX_POSTS_PER_SESSION;

  while (postIndex <= maxPosts) {
    try {
      const postSelector = `article:nth-of-type(${postIndex})`;
      if (!(await page.$(postSelector))) {
        console.log("No more posts found. Ending iteration...");
        return;
      }

      // LIKE FUNCTIONALITY - Simplified approach
      console.log(`Attempting to like post ${postIndex}...`);
      const likeResult = await page.evaluate((selector: string) => {
        const post = document.querySelector(selector);
        if (!post) return { success: false, reason: "Post not found" };

        // Find like button - try multiple selectors
        const selectors = [
          'svg[aria-label="Like"]',
          'svg[aria-label="Mi piace"]',
          'button[aria-label="Like"]',
          'button[aria-label="Mi piace"]',
          '*[aria-label*="Like"]',
          '*[aria-label*="Mi piace"]'
        ];

        let likeElement = null;
        for (const sel of selectors) {
          likeElement = post.querySelector(sel);
          if (likeElement) break;
        }

        if (!likeElement) {
          return { success: false, reason: "Like button not found" };
        }

        // Get the clickable parent (button)
        const clickTarget = likeElement.closest('button') || 
                           likeElement.closest('[role="button"]') || 
                           likeElement;

        const ariaLabel = clickTarget.getAttribute('aria-label') || 
                         likeElement.getAttribute('aria-label');

        if (ariaLabel && (ariaLabel.includes('Unlike') || ariaLabel.includes('Non mi piace più'))) {
          return { success: false, reason: "Already liked" };
        }

        // Click the like button
        (clickTarget as HTMLElement).click();
        return { success: true, reason: "Clicked successfully" };
      }, postSelector);

      if (likeResult.success) {
        console.log(`Post ${postIndex} liked successfully.`);
        await delay(CONFIG.DELAYS.AFTER_LIKE);
      } else {
        console.log(`Like failed for post ${postIndex}: ${likeResult.reason}`);
      }

      // GET CAPTION
      const captionSelector = `${postSelector} div.x9f619 span._ap3a div span._ap3a`;
      const captionElement = await page.$(captionSelector);

      let caption = "";
      if (captionElement) {
        caption = await captionElement.evaluate((el: HTMLElement) => el.innerText);
        console.log(`Caption for post ${postIndex}: ${caption}`);
      } else {
        console.log(`No caption found for post ${postIndex}.`);
      }

      // Expand caption if needed
      const moreLinkSelector = `${postSelector} div.x9f619 span._ap3a span div span.x1lliihq`;
      const moreLink = await page.$(moreLinkSelector);
      if (moreLink) {
        console.log(`Expanding caption for post ${postIndex}...`);
        await moreLink.click();
        await delay(CONFIG.DELAYS.EXPAND_CAPTION);
        if (captionElement) {
          const expandedCaption = await captionElement.evaluate(
            (el: HTMLElement) => el.innerText
          );
          console.log(`Expanded Caption for post ${postIndex}: ${expandedCaption}`);
          caption = expandedCaption;
        }
      }

      // COMMENT FUNCTIONALITY - Simplified approach
      const commentBoxSelector = `${postSelector} textarea`;
      const commentBox = await page.$(commentBoxSelector);
      
      if (commentBox) {
        console.log(`Commenting on post ${postIndex}...`);
        const prompt = `Craft a thoughtful, engaging, and mature reply to the following post: "${caption}". Ensure the reply is relevant, insightful, and adds value to the conversation. It should reflect empathy and professionalism, and avoid sounding too casual or superficial. also it should be 300 characters or less. and it should not go against instagram Community Standards on spam. so you will have to try your best to humanize the reply;`;
        
        const schema = getInstagramCommentSchema();
        const result = await runAgent(schema, prompt);
        const comment = result[0]?.comment;

        // Type the comment
        await commentBox.click();
        await delay(CONFIG.DELAYS.AFTER_COMMENT_CLICK);
        await commentBox.type(comment);
        await delay(CONFIG.DELAYS.AFTER_COMMENT_TYPE);

        // Try to submit the comment using page evaluation
        const submitResult = await page.evaluate((selector: string) => {
          const post = document.querySelector(selector);
          if (!post) return { success: false, reason: "Post not found" };

          // Look for Post button using XPath-like approach
          const walker = document.createTreeWalker(
            post,
            NodeFilter.SHOW_TEXT,
            null
          );

          let node;
          let postButton = null;

          while (node = walker.nextNode()) {
            if (node.textContent && (node.textContent.trim() === 'Post' || node.textContent.trim() === 'Pubblica')) {
              // Found text node, get the parent button
              let parent = node.parentElement;
              while (parent && parent !== post) {
                if (parent.tagName === 'BUTTON' || parent.getAttribute('role') === 'button') {
                  if (!parent.getAttribute('disabled') && !parent.getAttribute('aria-disabled')) {
                    postButton = parent;
                    break;
                  }
                }
                parent = parent.parentElement;
              }
              if (postButton) break;
            }
          }

          if (postButton) {
            (postButton as HTMLElement).click();
            return { success: true, reason: "Post button clicked" };
          } else {
            return { success: false, reason: "Post button not found" };
          }
        }, postSelector);

        if (submitResult.success) {
          console.log(`Comment posted on post ${postIndex} successfully.`);
          await delay(CONFIG.DELAYS.AFTER_COMMENT_POST);
        } else {
          console.log(`Post button not found, trying keyboard shortcuts...`);
          
          // Focus and try Enter
          await page.focus(commentBoxSelector);
          await delay(CONFIG.DELAYS.KEYBOARD_DELAY);
          await page.keyboard.press("Enter");
          await delay(CONFIG.DELAYS.AFTER_COMMENT_TYPE);
          
          // Check if comment was posted by seeing if textarea is empty
          const isPosted = await page.evaluate((selector: string) => {
            const textarea = document.querySelector(selector) as HTMLTextAreaElement;
            return textarea && textarea.value.trim() === '';
          }, commentBoxSelector);
          
          if (isPosted) {
            console.log(`Comment posted on post ${postIndex} via Enter.`);
          } else {
            console.log(`Comment posting failed for post ${postIndex}.`);
          }
        }
      } else {
        console.log("Comment box not found.");
      }

      const waitTime = Math.floor(Math.random() * (CONFIG.DELAYS.BETWEEN_POSTS.MAX - CONFIG.DELAYS.BETWEEN_POSTS.MIN)) + CONFIG.DELAYS.BETWEEN_POSTS.MIN;
      console.log(`⏰ Waiting ${Math.round(waitTime / 60000)} minutes before moving to the next post... (Current time: ${new Date().toLocaleTimeString()})`);
      await delay(waitTime);

      await page.evaluate(() => {
        window.scrollBy(0, window.innerHeight);
      });

      postIndex++;
    } catch (error) {
      console.error(`Error interacting with post ${postIndex}:`, error);
      break;
    }
  }
}

export { runInstagram };
