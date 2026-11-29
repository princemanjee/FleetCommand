// pseudocoode with javascript syntax highlighting just so i didnt have to do it in black and white, hence the .js
// NOTE i am only outlining things that are specific to my system. people already know what automat is, or how to do a hash lookup.
// so the only things i am filling in are thingss specific to my system. in other words the stuff leeft out is basically everyday shit
/*
BECAUSE MOTHERFUCKERS CANT READ AND ASSUME SHIT
the nonlinear dyanamic like behavior of SPO tunnels comes from the sigil meta programming layer
please read this before saying some dumbass shit
*/
// the production version will have a keepalive CLI interface and localhost http functionality
// PS there will be no deployment of container nonsense IE docker or whatever. just, you go to localhost:8080 in browser, boom interface loaded
let queue = [];
async function QPU(inputPattern) { // Quorum Processing Unit
		/*
		splits input into relational triple array
		relationalTriples() function has subject, object, and predicate using sigils, scope separated from action sigils
		this gives it nonlinear dynamic like results with almost no overhead
		*/
	  hashWrite(inputPattern. "tempMem");
	  /*
    inputs and responses are writen to the hash table in the tempMem section.
    it can record up to 100,000 messages and responses, then the last entry is overwritten aka a rolling list
    hashWrite() is a handy utility that lets you write to the hash table by section, conveniently.
	  */
		var tempList = [];
		var inputTunnels = relationalTriples(fanOut(inputPattern));
		var actionPacket = patternResolve(inputTunnels[0], true);
		if (actionPacket) {
			if (actionPacket.length > 1) {
				for (var i = 0; i < inputTunnels.length; i++) {
					var actionPacket = patternResolve(inputTunnels[i], true);
					tempList.push(actionPacket); // buffers all action to a temp list array
				}
			}
		}
		var revisedTempList = await invariantEnforcer(tempList);
		await automata(revisedTempList);
		/*
		self explanatory, orchestrates the action. also has reflect, delegate, etc.
		automaton does things like step wise coherence, oparssing of sigils etc.

		 NOTE in the production version QPU function will have a robust queue. not required for schematic
		*/
}

function pinInput(index) {
	/*
	marks an input in the tempMem section of the hash table as pinned, which means it will never be removed during list rollover
	*/
}

async function invariantEnforcer(tempList) {
	/*
	self observer system presides over the temp list when it buffers
	enforces correction of invariants
	does so by looking at what is and is not there based on at the time contextual needs
	lazy conservative unless emergency tripwire is signaled
	*/
	// PSEUDOCODE:
	// observer = new SelfObserver(tempList)          // wraps the buffer, snapshots pre-state
	// tripwire = false
	// for each item in tempList:
	//     violation = observer.detectInvariantViolation(item)
	//     if violation:
	//         if observer.isEmergency(item, violation):   // emergency tripwire
	//             tripwire = true
	//             observer.correctNow(item)               // immediate, non-lazy correction
	//         else:
	//             observer.markForContextualCorrection(item) // defer; lazy conservative
	//     // compare "what is present" vs "what is absent" against
	//     // the contextual needs recorded for this session:
	//     observer.reconcilePresenceAndAbsence(item, observer.contextualNeeds)
	// // only apply deferred corrections if tripwire OR context now demands it
	// revised = observer.applyContextualCorrections({ force: tripwire })
	// return revised
}

async function patternResolve(input) {
	/* 
	does hash table wildcard lookup
	activates more granular pattern scan all candidates returned
	does similarity vs dissimilarity and generates a confidence score for each item based on similarity intensity
	dissimilarity intensity obviously subtracts from similarity intensity 
	which lowers the overall confidence score
	input patterns can also contain sigils, scoped for pattern input system. separated from other sigil systems
	so lets say a pattern contains &n &op &n this means any number any math symbol any number.
	user sends 2+2? replaced to &n &op &n then if it matches a given thing, it is computed to 4 which becomes part of the answer
	IE: "the answer is <concatenated computed 2+2 here>"
	*/
	var allItems = hashLookup(input, wildcard);
	/*
	returns array of all matches.
	hash table goes by key:value resolution thus the wildcard is the input
	supports direct key or key wildcard, defaults to direct lookup unless wildcard parameter is true
	NOTE: pattern:action listings are nodes. and theyre in a section of the hash table called NODETABLE.
	every node listing has a unique ID for ease of use by various subsystems

	hashLookup has an adaptve system built in to determine if scan shoule go by cheap context or wildcard or both
	this also sets the later deepScan to which mode it should use.
	*/
	var actions = [];
	for (i = 0; i < allItems.length; i++) {
		/* 
		does more in depth pattern scan of similarity vs dissimilarity.
		similariity intensity raises confidence, dissimilarity lowers
		*/
		if (isUncertain(allItems[i])) var confidence = slightJitter(deepScan(allItems[i]));
		/*
		deepScan is a high resolution scan for both similarity and dissimilarity ensuring high quality confidence scores are preserved.
		uncertain actions are marked as uncertaiin in their listing. isUncertain() is a function that checks for this obviously
		*/
		else var confidence = deepScan(allItems[i]);
		
		if (confidence > 60) actions.push(allItems[i].actionPacket);
		/*
		an action packet is an action to take, can contain sigils that resolve to either functor or token as a meta programming system
		ill keep the sigils to the imaginatiion anything is doable, user can register ssigils and there are reserved sigils
		*/
	}
	if (actions[0]) {
		var aLen = actions.length;
		if (aLen > 1) {
			var actions = await duplicateCleanup(actions);
			/*
			duplicate actions for a given input are allowed, consider an answer can be strucutrally different but mean the same thing
			that is to say, duplicates are allowed so long as they are not identical structure.
			duplicateCleanup() enforces this. it will eliminate duplicates. leaving only one of the duplicates untouched so that there is only one variation
			this function also identifies if there are more than 20 duplicates to trim things back down to 20
			only 200 duplicates allowed for any given input. keep in mind how strict the deepScan() is
			anyuthing responding to the same input is pretty much guaranteed to be the same answer worded differently than other entries
			this is what i mean below by anti staleness. also the end user needs to be smart enough to know this when configuring anyway
			itd only be an issue for a configuration going out of its way to be stupid lol
			*/
			return actions[jrand(0, aLen)];
	    }
		/*
		if action array contains multiple posssible actions to take select one stochastically (spinbotttle)
		the point of duplicates is a simple anti staleness measure.
		*/
		return actions[0];
	}
	return false;
}

async function relationalTriples(fannedInputs) {
	/*
	Core execution grid consisting of exactly three operational data pipelines:
	[Tunnel 0: Subject]  [Tunnel 1: Predicate]  [Tunnel 2: Object]
	
	This is where "behavior is structure." Instead of multi-layered semantic trees,
	traffic law sigils intercept tokens at the entry/exit points of each tunnel 
	to create high-speed nonlinear dynamic loops.
	*/
	let activeTriples = [];
	
	// Loop through each fanned out variant to extract operational SPO vectors
	for (let variant of fannedInputs) {
		let currentTriple = { subject: null, predicate: null, object: null };
		
		/* 
		TRAFFIC LAW REGISTRY (SIGIL CONTROL GATES)
		The AI compiler can use optimized charCode matching for instantaneous routing:
		
		1. DIRECTIONAL OVERRIDES (Prefix: '>')
		   Example: >S or >O
		   Law: Forces absolute token redirection. Intercepts a value matching in one 
		        tunnel and physically projects it into another tunnel to override standard state.
		
		2. CONDITION GATES (Prefix: '?')
		   Example: ?P
		   Law: If the target tunnel is unassigned or fails high-res validation, 
		        instantly drop execution of the entire triple branch (lightweight short-circuit).
		
		3. RECURSIVE REFLECTORS (Prefix: '^')
		   Example: ^SPO
		   Law: Forces the output of the object tunnel back into the subject tunnel of the 
		        next cycle, establishing a lightspeed state feedback loop with zero matrix cost.
		        
		4. STATE LOCKS (Prefix: '!')
		   Example: !P
		   Law: Freezes the current state of that specific tunnel. Subsequent tokens hit a 
		        wall and cannot alter its value until an external tripwire releases it.
		*/

		// Slicing incoming tokens directly against the traffic laws
		// Let the agentic AI map the precise token array splits, matching the rules below:
		if (hasTrafficSigil(variant)) {
			// If directional override exists (>), re-route target allocation instantly
			// If condition gate fails (?), short-circuit loop and continue to next variant
			// If state lock active (!), preserve historical tunnel data, ignore current token
			// PSEUDOCODE:
			// shortCircuit = false
			// sigils = extractTrafficSigils(variant)  // ordered list: {type, source, target}
			// for each s in sigils:
			//     switch s.type:
			//         case '>':  // directional override
			//             srcVal = getTunnelValue(currentTriple, s.source)   // intercept in one tunnel
			//             setTunnelValue(currentTriple, s.target, srcVal)    // project into another
			//             break
			//         case '?':  // condition gate
			//             if tunnelUnassigned(currentTriple, s.target)
			//                OR !highResValidate(currentTriple, s.target):
			//                 shortCircuit = true                              // drop whole branch
			//             break
			//         case '^':  // recursive reflector
			//             reflectQueue.push({ from: 'O', to: 'S' })           // next-cycle feedback
			//             break
			//         case '!':  // state lock
			//             lockTunnel(currentTriple, s.target)                 // freeze; ignore token
			//             break
			//     if shortCircuit: break
			// if shortCircuit: continue                                    // next variant
			// // after overrides/locks: standard assignment for remaining unlocked tunnels
			// if !isLocked(currentTriple, 'subject'):
			//     currentTriple.subject = variant.extractedSubject
			// if !isLocked(currentTriple, 'predicate'):
			//     currentTriple.predicate = variant.extractedPredicate
			// if !isLocked(currentTriple, 'object'):
			//     currentTriple.object = variant.extractedObject
		} else {
			// Standard deterministic 3-tunnel assignment pipeline
			currentTriple.subject = variant.extractedSubject;
			currentTriple.predicate = variant.extractedPredicate;
			currentTriple.object = variant.extractedObject;
		}
		
		if (currentTriple.subject && currentTriple.predicate) {
			activeTriples.push(currentTriple);
		}
	}
	return activeTriples;
}

function slightJitter(sValue) { // adds ppositive or negativee jitter on a coinflip
	if (sValue < 100 && sValue >= 60) { // 100 is max confidence value, no jitter on max outs
		var r = jrand(0, 1);
		var jitterRange = jrand(10, 20);
		if (r === 1) {
			for (var i = 0; i < jitterRange; i++) {
				sValue--;
				if (sValue === 60) break;
			}
			return sValue;
		}
		for (var i = 0; i < jitterRange; i++) {
			sValue++;
			if (sValue === 100) break;
		}
		return sValue;
	}
	return sValue;
}

function fanOut(str) {
	/*
	contains a thesauruss and an anti thesaurus associative dictionary.
	for example human race vs running a race.
	loops through and finds as many synonymous strings for str as possible. with a random ceiling and floor starting index. it doesnt do full iterate
	no need for full iterate my organic brain doesnt fan out a billion words either for a single receptor tickle
	returns an array containing the original string and the fan out strings
	relationalTriples() just loops through the array for relational triple matches for every fan out
	NOTE: these resources are also stored in the hash table in their own section
	thesauarus lookups go by direct key. and return an array of fan outs.
	fnaOut(str) grabs each word in the fan out using regex and string wizardry it grabs everything in str that has a direct key match in thesaurus
	contructs an array of possible alternative combinations along with the original string.
	*/
	// PSEUDOCODE:
	// FanOutStrArray = [str]                                   // always seed with original
	// words = tokenize(str)                                    // regex / string wizardry
	// for each word in words:
	//     key = normalize(word)
	//     if THESAURUS.has(key):                               // direct key lookup
	//         syns = THESAURUS.get(key)                        // array of fan outs
	//         if ANTITHESAURUS.has(key):                       // e.g. "race" trap
	//             syns = filterOutFalsePositives(syns, ANTITHESAURUS.get(key), str)
	//         // random floor/ceiling - do NOT full iterate
	//         floor = jrand(0, max(0, syns.length - 1))
	//         ceil  = jrand(floor, min(syns.length - 1, floor + MAX_FAN_STEP))
	//         for i in floor..ceil:
	//             variant = str.replace(word, syns[i])
	//             if variant !== str and !FanOutStrArray.includes(variant):
	//                 FanOutStrArray.push(variant)             // alternative combination
	// // de-dup structurally identical combinations before returning
	// return mathReplace(FanOutStrArray); // this means even things like two plus two and 2 plus two etc get procedural treatment no matter what
}

function mathReplace(strArray) {
	/*
	has a heuristic of math related strings in an array user can add to on the fly
	replaces math strings in str with math sigils. (loops thru array to do so)
	thanks have a nice day
	*/
	// PSEUDOCODE:
	// out = []
	// for each s in strArray:
	//     mutated = s
	//     for each entry in MATH_HEURISTIC (user-extensible):   // e.g. {phrase:"two", sigil:"&n"},
	//                                                          //      {phrase:"plus", sigil:"&op"}
	//         if entry.matches(mutated):
	//             mutated = entry.replace(mutated, entry.sigil) // "2+2" / "two plus two" -> "&n&op&n"
	//     out.push(mutated)
	// return out
}

function sleep(ms) {
	return new Promise(resolve => setTimeout(resolve, ms));
}

function jrand(myMin, myMax) {
  return Math.floor(Math.random() * (myMax - myMin + 1) + myMin);
}

async function automata(transientMem) {
	/*
	parses sigils, does procedral step wise logic. 
	replaces a random amount of words with random synonyms using thesaurus tools to prevent anti staleness
    some resources will be marked as NOTOUCH which signals that the orchestrator should NOT do thesaurus replacement.
    the user can define this as a configuration option for any action
    to clarify actiojn packets themselves can have NOTOUCH enabled at user discretion
	*/
	// PSEUDOCODE:
	// for each actionPacket in transientMem:
	//     // node-level sigils use prefix &sigilname (macros), parsed HERE (not in patternResolve)
	//     sigils = parseNodeSigils(actionPacket)               // scope: node system
	//     resolved = []
	//     for each sig in sigils:
	//         resolved.push(resolveMacro(sig))                 // functor OR token
	//     // procedural, step-wise coherence
	//     steps = buildProceduralSteps(resolved)               // reflect, delegate, etc.
	//     for each step in steps:
	//         executeStep(step)                                // step-wise logic
	//     // anti-staleness (respect NOTOUCH)
	//     if !actionPacket.NOTOUCH:
	//         words = tokenize(actionPacket.output)
	//         n = jrand(1, maxSynonymSwaps(actionPacket))
	//         for i in 0..n:
	//             w = pickRandomReplaceableWord(words)
	//             if THESAURUS.has(normalize(w)):
	//                 words[w] = randomChoice(THESAURUS.get(normalize(w)))
	//         actionPacket.output = join(words)
	//     markNodeFired(actionPacket.nodeId)                   // node cannot fire >1x per session
}

/*
BIG CLARIFYING IMPORTANT NOTICES:
SPO tunnels are sigil governed (functor or token, scope reserved for the SPO system. meaning the sigils dictate behavior of every tunnel.)
gets nonlinear dynamic results without needing the structure to be more than three tunnels. behavior is structure.
there are reserved sigils as well as user applied sigils
the sigl systemss must be further defined for each component. not just the SPO tunnel
that comes next. need input so many options so much sexy so little time

each sigil system has its own prefix. like for nodes the sigil prefix is &sigilname
sigils for nodes are macros. whereas for relational triples theyre more like traffic rules
the automaton orchestrator is what parses sigils for nodes. this avoids resource contention issues.

A node cannot fire more than once in a given session. This prevents fanOut() from spamming duplicate answers.

the wildcard lookup should include cheap context scan. there iss an algorithm that examines a given input. determines if its better to pattern scan it
or context scan, or a hybrid of both. if its a context scan hash lookup uses a cheap context evaluation of inputs to give a sparse candidate set
and so on if its both it does wildcard and context and so on self explanatory. this extends to the deep scan. 
deep scan will go by context only if the adaptive system determined this and so on
deepscan returns a confidence no matter what mode it is in.
the context system for both cheap and in depth is stored in the hash table intheir own sections
end user can add to it on the fly
*/

// ---------------------------------------------------------------------------
// PSEUDOCODE STUBS for helpers referenced above but not yet defined.
// These are intentionally left as pseudocode so the "real" bodies can be
// compiled/optimized later without committing to an implementation.
// ---------------------------------------------------------------------------

function hashLookup(input, wildcard) {
	// PSEUDOCODE:
	// mode = adaptiveScanDecision(input)   // 'cheap-context' | 'wildcard' | 'both'
	// setDeepScanMode(mode)                // informs deepScan() later
	// candidates = []
	// if mode includes 'cheap-context':
	//     ctx = cheapContextEval(input)
	//     candidates += CONTEXTTABLE[ctx]  // sparse candidate set
	// if mode includes 'wildcard' || wildcard === true:
	//     candidates += NODETABLE.matches(input, { useWildcard: true })
	// // direct key lookup is the default when wildcard is falsy:
	// else:
	//     candidates += NODETABLE.get(input) || []
	// return dedupeByNodeId(candidates)
}

function deepScan(item) {
	// PSEUDOCODE:
	// mode = item.scanMode                // set by hashLookup: 'cheap-context' | 'wildcard' | 'both'
	// sim = 0; dis = 0
	// if mode includes 'cheap-context':
	//     sim += contextSimilarity(item, currentInputContext)
	//     dis += contextDissimilarity(item, currentInputContext)
	// if mode includes 'wildcard':
	//     sim += patternSimilarity(item, currentInputPattern)
	//     dis += patternDissimilarity(item, currentInputPattern)
	// confidence = clamp(normalize(sim - dis), 0, 100)   // dissimilarity SUBTRACTS
	// return confidence
}

function isUncertain(item) {
	// PSEUDOCODE:
	// return item.uncertain === true      // flagged in the node listing
}

async function duplicateCleanup(actions) {
	// PSEUDOCODE:
	// // identical STRUCTURE = true duplicate (drop all but one).
	// // semantically equivalent but structurally different = KEEP.
	// seen = {}
	// unique = []
	// for each a in actions:
	//     sig = structuralSignature(a)    // structure only, ignore wording
	//     if !seen[sig]:
	//         seen[sig] = true
	//         unique.push(a)              // "leaving only one of the duplicates untouched"
	// // trim: more than 20 duplicates -> back down to 20
	// if unique.length > 20:
	//     unique = unique.slice(0, 20)
	// // hard cap: only 200 duplicates allowed for any given input
	// if unique.length > 200:
	//     unique = unique.slice(0, 200)
	// return unique
}

function hasTrafficSigil(variant) {
	// PSEUDOCODE:
	// return variant.tokens.some(t => /^[>?^!]/.test(t))
}

function saveSpecimen(file) {
	/*
	saves all specimen configuration (nodes, thesasaurus, context, user defined sigils etc) to a json file
	*/
}
function loadSpecimen(file) {
	/*
    parses the json into hash table storage for specimen reuse
	*/
}

/*
FURTHER NOTES AND CLARIFICATIONS. THIS IS A BIGGER DEAL THAN IT LOOKS

a universal substrate for all ai camps. voter nodes have a sigil meeta programming layer they can be entire applications. so one node can be an MLP another fuzzy logic and so on. the automaton orchestrator doesnt care how a vote is generated. it only cares that the contract is upheld. this substrate makes society of mind not only possible it makes it simple.

the SPO sigilss allow pseudo nonlinear pseudo dynamic outcome. three tunnels have infinite behavioral outcomes. with little overhead. to the end user its the same nonlinear hyper dynamic result



PROOF OF CONCEPT COMING SOON OUTLINEED BELOW:

you go to any good agentic LLm explain thee archiitecture thoroiughly and then tell it what kkind of specimen you want ask for json save file contents not just nodes all configuration. let the LLM test it etc. boom new specimen on the spot.

if you confiigure a specimen properly. you can make an application that solves advanced differentials and other things digitaal fails out very fast. how? its not computing it through parameter scaling, its using analog like methods it follows patterns and context until everything aligns

SYSTEMS COHERENCE ANALOGS

i looked at what all cellular systems seem to share in terms of coherence. that iis to say function without high fidelity form.
simple: 
global pathway (cheap sparse candidate location, general traffic regulation via SPO) -> 
local bind sights -> quorum excitation ->
signal escalation to external systems (self observer and automaton orchestrator)
*/

/*
RESERVED NODE SIGILS
&current_input -> current user input
&turing(operation) 8 turing complete operations. same ones brainfuck uses but with human readable op handles
&automata(configuration parameters, time out) NOTE this operation summons an atuomata agent. has nothing to do with the orchestrator automaton or subsystem automatons. once its operation finishes or it times out it is cleared from memeory its a JIT tool.
&calc(number, operation, number||number, operation, number || &combineSlots('multiply')) // multi slot calculator does as many rows of operations as needed with each row divided by || and &combineSlots() combines all outcomes with specified operation.
&wCard(pie*) OR &wCard(*pie*) OR &wCard(*pie)
&n (any number)
&op (any math operation)
&equals (= but in any notation even equals as a word)
&LookUp(search string, wildcard=true) // works exactly like hashLookup() kinda self explanatory if wildcard is true it goes by wildcard otherwise it goes by key 
&isTrue(condition #1, condition #2, etc, etc) (has unlimited conditional slots only returns true if all slots are valid at the time)
&concatenate -> concatenates values IE value 1 &concatenate value 2 -> glues value 1 and 2 together
&ifThen(condition, action) action can either return text or perform any myriad of sigil operations

NOTE
&automata() has a user set time out (unique for each spawn) and every user dispatched automaton happens in its own new thread space. there are 8 threads total. if all 8 are in use the current automaton(s) must queue. user can increase how many threads that can be used here. by default there are 8 threads reserved for sigil summoned automatons

ALL SYSTEMS THAT USE SIGILS (pattern bind, action signaling, relational triples) ARE SCOPED SEPARATE FROM EACH OTHER TO AVOID RESOURCE LOCKS. t enssure this they all have unique pefixes

NOTE sigils can be used inside/with other sigils

IMAGE PROCESSING SYSTEMS OUTLINE: (will elaborate on all of this in the pseudocode once regular nodes are solid, this is a floor plan)
image nodes work identiically to regular nodes but all scan methods are tailored specifically for nonlinear SDF parameters.
that means there is a cheap scan for ssparse candidate return then the more advanced similartiy vs dissimilarity = confidcne with optional jitter
nonlinear SDF parameter plan:
xArray, yArray, colorArray, brightnessArray, position, size, resolution ->
all arrays are row aligned so xArray[0] yArray[0] colorArray[0] and brightnessArray[0] are aligned.
image data is alsso pre processed through an eye system. eye system plan below:
there is edge blurring and peripheral focus (the OCR system doesnt have edge blurring or focus its a separate snapshot of the entire visual)
there are also scan options. by default the peripheral focus blur window goes by the center of the visual field. the blur and focus can be modulated however
a scan works as follows:
the peripheral focal gets center out convex concave cut out. the background is cut out separately but both are sent through at the same time. just separated
so an image is sent through the specimen evaluation system in a json arraywhere the first parameter is the focal the second is the background.
as such image nodes have two bind points. both must have a confidence above 60 to trigger an action.
now, how does the specimee ndeal with scan and modulation and how doess it know what to scan and when?
every 500 ms a cheap scan is done on the current visual field (eyes are constantly on)
there is a hash table section called VISUAL AROUSAL with a list of non linear sdf parameters the user specifies, these are patterns the specimen seeks out
if the currently focused visual input has a cheap match it escalates to a full scan otherwise discarded. now, the peeripheral focus can change
if anything in the visual field changes majorly the speciimen will redirect focal attention to the change. keep in kind cheap scans do not require GPU
the high resolution scan requires JIT GPU acceleration, and works as follows:
the current visual being processed gets an angle fan out. in other words it is spun in 180 degrees and every frame is dispatched to be scanned.
just like with regular nodes a node cannnot submit an action more than once per cycle to avoid spamming. the same random select happens for duplicates
same cleanup and so on. now if any dispatched visual gets 60 confidence or higher, escalate to action submission which works just likee regular nodes.
however, action submisssion for visuals should have its own sigil system of which i am unsure how i want to do that yet. option fatigue
image nodes come later on in development as they fit in easily with the framework i focus on regular nodes and such until i getr that perfected

NOTE
by default both the focal and the background must ssurpass 60 confidence for action submission. HOWEVER a node can be configured for individual items
IE a node can be set up to where it only needs to match background 60 points. or it only needs to match the peripheral. and so on

there is also a simple OCR system that convets textt seen in visuals to regular text that gets sent through the normal textual node channels.
if text arousal is high enough (peripheral and text arousal are separate things).
this is just a quality of life thing to have

ABOUT RELATIONAL TRIPLES AND IMAGE NODES
to insure uniform configuration for both node types, RGB is used instead of SPO for images (red greeen blue)


NOTE:
once image nodes are sorted, the automata orchestrator will e able to summon a JIT ephemeral fuzzy art system.
orchestrator, if context calls for it. summons this resource. hands it relevant non linear SDF data to go by in a json packet
as well as other useful visual directives system uses JIT gpu acceleration as well.
fuzzy art needs no long term meory. visual data is alrready presennt in the main system via non linear sdf parameteers etc etc
*/



