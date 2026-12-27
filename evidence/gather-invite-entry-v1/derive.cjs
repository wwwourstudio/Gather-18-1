const crypto=require('node:crypto');
function derive(s){if(crypto.createHash('sha256').update(s).digest('hex')!=='e5721ed075ebdfdbec2335c0f19e6cdd5590a2a689fbd89bb5c0cdba0893b01a')throw Error('exact Gather base changed');const replace=(a,b)=>{if(s.split(a).length!==2)throw Error('exact source seam mismatch');s=s.replace(a,b)};
 const start=s.indexOf('      guestIso.checkRecovery().then('),end=s.indexOf('      if (S.state?.rec?.on',start);if(start<0||end<0)throw Error('recovery seam not found');
 replace(s.slice(start,end),`      // The recorder exposes synchronous metadata here, not a recovery Blob or Promise.
      // Finding an earlier recording must never interrupt entry or implicitly open a file.
      const guestRecovery = guestIso.checkRecovery();
      if (guestRecovery) toast('Found an unsaved local ISO camera track from an earlier session. The recovery data is unchanged.', { ms: 14000 });
`);
 replace("          return;\n        } catch {}\n      }\n      openEnter(mode, linkCode);",`          return;
        } catch (err) {
          // A failed setup step after membership was established is not a request to invite guests.
          if (S.studio) {
            toast('Joined the studio, but a setup step did not finish. Reopen the studio to retry.', { err: true });
            return;
          }
        }
      }
      openEnter(mode, linkCode);`);
 replace("  catch (err) {\n    if (err.handled) { toast(err.message, { err: true }); return; }\n    setEnterMode(enterMode);",`  catch (err) {
    if (err.handled) { toast(err.message, { err: true }); return; }
    if (S.studio) { toast('Joined the studio, but a setup step did not finish. Reopen the studio to retry.', { err: true }); return; }
    setEnterMode(enterMode);`);
 return s;}
module.exports={derive};
