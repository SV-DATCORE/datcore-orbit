# Tester Orbit dès l’ouverture de session

En mode classique, Windows charge l’Explorateur puis lance Orbit. L’option de masquage laisse donc le temps à la barre Windows d’apparaître. En mode exclusif, Windows lance Orbit comme interface de session. L’objectif est de voir uniquement la barre Orbit dès la sortie de l’écran de connexion.

**Ce mode reste expérimental.** Un test filmé sur une vraie ouverture de session doit encore confirmer l’absence de flash. L’Explorateur fournit normalement les icônes du bureau, la zone de notification et plusieurs raccourcis. Certaines de ces fonctions peuvent manquer.

## Démarrer plus tôt en conservant l’Explorateur

Avec la version EXE installée pour ton compte, active le lancement à la connexion. Dans **Paramètres → Général → Applications au démarrage**, choisis **Essayer une fois** ou **Activer à chaque connexion**. Le Planificateur de tâches remplace alors le lancement classique d’Orbit pour ce compte. Tu peux annuler l’essai ou choisir **Revenir au mode classique** au même endroit.

Compare le délai total sur plusieurs connexions. Windows peut encore afficher brièvement sa barre. Cette option conserve le bureau et les raccourcis de l’Explorateur. Les étapes suivantes concernent uniquement le mode exclusif.

## Préparer un essai réversible du mode exclusif

1. Utilise une machine virtuelle ou un compte de test avec un autre compte administrateur accessible. Vérifie que l’édition de Windows prend en charge la [stratégie d’interface utilisateur personnalisée](https://learn.microsoft.com/fr-fr/windows/client-management/mdm/policy-csp-admx-winlogon#customshell).
2. Installe Orbit sur le compte de test. Termine la configuration, vérifie que la barre ouvre les applications et désactive **Lancer à l’ouverture de session** dans les paramètres généraux. Relève le chemin complet du fichier installé `orbit.exe`.
3. Dans l’éditeur de stratégie de groupe ciblant **uniquement le compte de test**, ouvre **Configuration utilisateur → Modèles d’administration → Système → Interface utilisateur personnalisée**. Active cette stratégie et indique le chemin de `orbit.exe` sans argument. Vérifie que le compte administrateur de secours garde son interface habituelle.

## Vérifier la barre et le retour à Windows

1. Filme l’écran depuis un autre appareil avant de te connecter. Contrôle image par image la transition vers le bureau, sur chaque écran. Note tout passage de la barre Windows, même très bref.
2. Lance une application, change de fenêtre, puis ouvre un dossier. Vérifie aussi les raccourcis Windows et le retour de veille. Si l’Explorateur recrée sa barre, Orbit essaie de la masquer et consigne sa détection dans `%APPDATA%\datcore-orbit\exit.log`. Un journal vide ne prouve pas l’absence de flash.
3. Dans **Paramètres → Général → Applications au démarrage**, vérifie que la dernière connexion indique **Mode exclusif** et relève les trois durées décrites ci-dessous. Compare-les à la vidéo.
4. Appuie sur **Ctrl + Alt + Maj + R** pour revenir à l’Explorateur pendant la session. Vérifie ensuite une deuxième connexion. Si la barre ne répond pas aux contrôles de démarrage sous 30 secondes, ou si Orbit se ferme, le superviseur tente de rétablir l’Explorateur.

## Lire les mesures

Pour comparer les deux modes, commence par une connexion automatique en mode classique avec Orbit 2.1.8 ou une version ultérieure. Passe ensuite au mode exclusif sur le compte de test. Orbit garde les deux dernières mesures locales. Relancer l’application à la main ne les remplace pas.

- **Avant Orbit** mesure le temps écoulé entre l’ouverture de session indiquée par Windows et la création du processus de la barre. Le démarrage du superviseur est inclus en mode exclusif.
- **Chargement** mesure le temps nécessaire à Orbit pour afficher une zone utilisable. Le délai indiqué au-dessus du tableau concerne le lancement en cours, y compris après une relance manuelle.
- **Total** additionne ces deux durées approximatives. Le démarrage du PC et la saisie du mot de passe sont exclus. Si Windows ne fournit pas une heure de connexion fiable, Orbit indique les durées manquantes comme indisponibles.

Le message sous le tableau concerne la dernière connexion mesurée. Orbit vérifie si Windows signale une barre visible sur un écran entre le lancement de la barre Orbit et sa disponibilité, pendant 30 secondes au maximum. Une apparition antérieure au démarrage d’Orbit ou entre deux contrôles peut lui échapper. Seule la vidéo permet de juger la transition visuelle.

## Vérifier le masquage sur plusieurs écrans

Ces contrôles fonctionnent aussi en mode classique. À partir de la version 2.1.10, ouvre **Paramètres → Général → Visibilité**, choisis **Masquage auto** et laisse **Dock sur tous les écrans** activé. Désactive **Seulement sur le bureau** pour cet essai si cette option est proposée.

1. Essaie un délai de 100 ms puis de 2 000 ms. Quand le pointeur quitte la barre, le délai précède le début de l’animation. Le retour au bord doit la rappeler immédiatement. Vérifie qu’un menu ouvert la garde accessible.
2. Lance une vidéo en plein écran sur un écran. Fais apparaître puis disparaître la barre sur l’autre écran, même pendant la transition. Inverse les écrans puis quitte le plein écran avec Alt+Tab.
3. Modifie l’échelle ou la résolution de l’écran secondaire. Vérifie la position des icônes et les zones de clic. Recommence après une sortie de veille et après avoir débranché puis rebranché l’écran.
4. Rétablis tes réglages de départ. Le délai par défaut est de 400 ms.

## Annuler l’essai

Pour revenir durablement au bureau habituel, remets la stratégie sur **Non configurée** depuis le compte administrateur de secours, puis reconnecte le compte de test. Fais-le avant de désinstaller Orbit ou de déplacer son exécutable. Le raccourci de secours concerne uniquement la session en cours.

Les suspensions d’applications au démarrage sont indépendantes du mode exclusif. Restaure dans Orbit les entrées que tu souhaites retrouver avant sa désinstallation.
